// swarm-5qt: the wake has to reach the lane that filed the ask.
//
// Measured: originFinishedNotice -> postNotice spawned `lane-post`, which does
// not exist on this machine. An answered ask whose origin process was
// verifiably finished was stored, `routed_at` stayed NULL, and the origin lane
// was never told. pi-rooms is the transport the fleet actually runs, and a
// message queued in its inbox survives the lane being gone for hours — which is
// exactly what a finished origin needs.
//
// Everything here uses a temp dir through the module's path parameter (or
// PI_ROOMS_DIR); nothing reads the real ~/.pi/agent/rooms.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { laneIdentity } from '../src/origin-process.js'
import { originFinishedNotice } from '../src/pane-notice.js'

const rooms = () => mkdtempSync(join(tmpdir(), 'unblock-rooms-'))

function inbox(dir, name) {
  const box = join(dir, 'inbox', name)
  if (!existsSync(box)) return []
  return readdirSync(box)
    .filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(readFileSync(join(box, file), 'utf8')))
}

function answeredAsk(origin = {}) {
  return {
    ticket: 'ub_5qt000',
    title: 'Pick the rollout colour',
    fields: [{ name: 'colour', label: 'Colour', type: 'text' }],
    answers: { colour: 'blue-7Q' },
    origin,
  }
}

/** Run one case with PI_ROOMS_DIR pointed at `dir`, then put the env back. */
async function withRooms(dir, run) {
  const saved = process.env.PI_ROOMS_DIR
  process.env.PI_ROOMS_DIR = dir
  try {
    return await run()
  } finally {
    if (saved === undefined) delete process.env.PI_ROOMS_DIR
    else process.env.PI_ROOMS_DIR = saved
  }
}

test('an answered ask to a finished lane lands in that lane\'s pi-rooms inbox', async () => {
  const dir = rooms()
  const outcome = await withRooms(dir, () => originFinishedNotice(answeredAsk({ lane_name: 'tui-three-fixes', pane_id: 'w17:p56' })))
  assert.equal(outcome, 'sent')

  const messages = inbox(dir, 'tui-three-fixes')
  assert.equal(messages.length, 1, 'one message, in the lane\'s undelivered inbox')
  assert.equal(messages[0].from, 'unblock')
  assert.deepEqual(messages[0].to, ['tui-three-fixes'])
  assert.ok(messages[0].id, 'pi-rooms identifies a message by id')
  assert.ok(messages[0].queuedAt, 'a queued message records when it was written')
  assert.match(messages[0].text, /ub_5qt000/, 'the message names the ticket')
  assert.match(messages[0].text, /blue-7Q/, 'and carries the answer')
  assert.equal(messages[0].topic, 'unblock-origin-finished')
  assert.ok(existsSync(join(dir, 'receipts', `${messages[0].id}.json`)), 'and its delivery receipt')
})

test('a missing pi-rooms store is a failure outcome, never a throw', async () => {
  const dir = join(rooms(), 'absent')
  const { deliverNotice } = await import('../src/rooms-notice.js')
  let outcome
  assert.doesNotThrow(() => {
    outcome = deliverNotice({ to: 'tui-three-fixes', topic: 'unblock-origin-finished', text: 'test', dir })
  })
  assert.equal(outcome, 'failed')
  assert.equal(existsSync(dir), false, 'a missing store is not invented behind the operator\'s back')
})

test('an ask with no usable recipient returns a distinct outcome', async () => {
  const dir = rooms()
  await withRooms(dir, async () => {
    assert.equal(await originFinishedNotice(answeredAsk({ pane_id: 'w17:p99' })), 'no-recipient',
      'a pane with no pi-rooms registration cannot be addressed')
    assert.equal(await originFinishedNotice(answeredAsk({})), 'no-recipient',
      'no lane name and no pane is still not "sent"')
  })
  assert.deepEqual(inbox(dir, 'unblock'), [], 'nothing was written')
})

test('a registered pane resolves to the lane name that owns it', async () => {
  const dir = rooms()
  mkdirSync(join(dir, 'registry'), { recursive: true })
  writeFileSync(join(dir, 'registry', 'owner-lane.json'), JSON.stringify({ name: 'owner-lane', paneId: 'w1:p1' }))
  const outcome = await withRooms(dir, () => originFinishedNotice(answeredAsk({ pane_id: 'w1:p1' })))
  assert.equal(outcome, 'sent')
  assert.equal(inbox(dir, 'owner-lane').length, 1, 'the pane pin is resolved through the documented registry correlation')
})

test('a pi lane records its pi-rooms name as the durable wake recipient', () => {
  assert.equal(laneIdentity({ PI_ROOMS_NAME: 'tui-three-fixes' }).lane_name, 'tui-three-fixes')
  assert.equal(laneIdentity({ PI_ROOMS_NAME: 'rooms-name', UNBLOCK_LANE_NAME: 'explicit' }).lane_name, 'explicit',
    'an explicit lane name still wins')
})