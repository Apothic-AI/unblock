// swarm-qzc: the CLI could not file a page ask.
//
// Measured: `unblock file page.json` with "kind":"page" exited 4 with
// `fields: an ask needs at least one field`, because cliAskPayload overwrote the
// spec's kind with the SUBCOMMAND name ("file"). The daemon then applied the
// non-page rule. The subcommand names the verb, but the body may be more
// specific: its `kind` is the ask's, and the verb only fills it in when absent.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before } from 'node:test'
import { cliEnv } from './helpers/lane-env.js'

const state = mkdtempSync(join(process.env.UNBLOCK_TEST_TMPDIR || tmpdir(), 'unblock-cli-page-'))
process.env.UNBLOCK_STATE_DIR = state
process.env.UNBLOCK_CONFIG_DIR = join(state, 'config')
process.env.UNBLOCK_SECRET_BACKEND = 'env'
for (const name of ['UNBLOCK_PORT', 'UNBLOCK_AUTH', 'UNBLOCK_ORIGIN_PID', 'HERDR_SESSION_ID', 'CLAUDE_SESSION_ID', 'UNBLOCK_LANE_POST_BIN']) {
  delete process.env[name]
}
const { startDaemon } = await import('../src/daemon.js')
const cli = join(import.meta.dirname, '..', 'bin', 'unblock.js')

function run(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      env: { ...cliEnv(), UNBLOCK_STATE_DIR: state }, stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill(), 10000)
    child.stdout.setEncoding('utf8').on('data', (data) => { stdout += data })
    child.stderr.setEncoding('utf8').on('data', (data) => { stderr += data })
    child.on('error', reject)
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }) })
    child.stdin.end(input)
  })
}

const PAGE = {
  kind: 'page', purpose: 'decision', only_you: 'judgment', project: 'cli-page',
  title: 'Pick the rollout plan', why: 'Two plans, one call.',
  tried: ['I read both plans and either works technically.'],
}

let daemon
before(async () => {
  daemon = await startDaemon({ port: 0 })
  process.env.UNBLOCK_PORT = String(daemon.port)
})
after(async () => {
  await daemon?.close()
  rmSync(state, { recursive: true, force: true })
})

test('`unblock file` with a page spec files a page ask, not a fieldless file ask', async () => {
  const filed = await run(['file', '--json', '-'], JSON.stringify(PAGE))
  assert.equal(filed.status, 0, filed.stderr)
  const ask = JSON.parse(filed.stdout)
  assert.equal(ask.kind, 'page', 'the spec\'s kind survives the subcommand')
  assert.equal(ask.status, 'draft', 'a page ask starts as a draft until its author is ready')
  assert.deepEqual(ask.fields, [], 'a page ask has no inline fields: the page is the question')
  assert.ok(ask.page?.file?.endsWith('index.html'), 'and the daemon hands back the page to edit')
})

test('a spec without kind still becomes the subcommand\'s kind', async () => {
  const filed = await run(['file', '--json', '-'], JSON.stringify({
    purpose: 'decision', only_you: 'judgment', project: 'cli-page',
    title: 'Choose the badge colour', why: 'The palette has two remaining slots.',
    tried: ['I checked the palette doc and both colours fit.'],
    fields: [{ name: 'colour', type: 'text', label: 'Colour', required: true, recommend: { value: 'Blue', why: 'Matches the nav.' } }],
  }))
  assert.equal(filed.status, 0, filed.stderr)
  assert.equal(JSON.parse(filed.stdout).kind, 'file', 'the verb is the default, and it still applies')
})

test('a page spec carrying fields is refused for that, not for missing fields', async () => {
  const filed = await run(['file', '--json', '-'], JSON.stringify({
    ...PAGE,
    fields: [{ name: 'colour', type: 'text', label: 'Colour', required: true }],
  }))
  assert.equal(filed.status, 4)
  assert.match(filed.stderr, /omitted for a page ask/, 'the error names the inconsistency')
  assert.doesNotMatch(filed.stderr, /at least one field/, 'not the wrong repair')
})