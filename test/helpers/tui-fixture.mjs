/**
 * Boot a throwaway daemon with one long-bodied ask, so a TUI frame can be read
 * against real data. Nothing touches the real queue: the state dir is a temp
 * dir and the daemon binds port 0.
 *
 * Returns { env, ask, close } — `close()` stops the daemon and removes the temp
 * dir. The dir is tracked by the shared reaper as well (swarm-80z): this fixture
 * created one per boot and removed none, and 919 `unblock-frame-*` dirs had piled
 * up in the temp dir by 2026-11-30.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { trackScratchDir } from './daemon-instance.mjs'

export const LONG_ASK = {
  kind: 'park', purpose: 'question', only_you: 'judgment', project: 'wrap-test',
  title: 'Pick the staging banner wording',
  why: 'The banner runs across the top of every staging page, and the current copy was written for the '
    + 'internal team. Customers now see staging during onboarding, so the wording has to warn without '
    + 'alarming, name the environment plainly, and avoid the word production anywhere in the sentence.',
  steps: [
    'Read the three drafts in the doc and the review thread where the conflict came up, then say which one you want.',
    'If none fit, write the line you want in the field below and the agent will use it verbatim.',
  ],
  links: [{ label: 'Banner copy drafts', url: 'https://example.invalid/docs/staging-banner-copy-drafts-and-notes' }],
  fields: [{
    name: 'pick', type: 'choice', label: 'Which draft goes live', required: true,
    choices: [{ value: 'a', label: 'Draft A' }, { value: 'b', label: 'Draft B' }],
  }],
}

export async function bootFixtureDaemon({
  ask = LONG_ASK,
  // A page ask is filed as a draft (out of the queue) until its author marks it
  // ready; the TUI only deals open asks, so a page fixture says so here.
  ready = false,
  // What the daemon would have collected from herdr (plugin/herdr.js paneOrigin).
  // Defaults to the sparse shape an old ask or a stock build carries, so the
  // fallback rendering is what an existing test sees.
  origin = { agent: 'codex', workspace_name: 'wrap-test', pane_id: '1' },
} = {}) {
  const stateDir = trackScratchDir(mkdtempSync(join(tmpdir(), 'unblock-frame-')))
  process.env.UNBLOCK_STATE_DIR = stateDir
  process.env.UNBLOCK_CONFIG_DIR = join(stateDir, 'config')
  process.env.UNBLOCK_SECRET_BACKEND = 'env'

  const { startDaemon, loadOrCreateSecret } = await import('../../src/daemon.js')
  const auth = loadOrCreateSecret()
  const daemon = await startDaemon({ port: 0 })
  const base = `http://127.0.0.1:${daemon.port}`

  const filed = await fetch(`${base}/api/asks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth}` },
    body: JSON.stringify({
      ask: { tried: ['Checked the CLI and the API; neither can make this call.'], ...ask },
      origin,
    }),
  })
  // A fixture that cannot file must not leave its daemon listening: the test
  // runner waits for every open handle, so a red fixture would hang the gate
  // instead of printing a summary. Close before throwing.
  if (!filed.ok) { const text = await filed.text(); await daemon.close(); throw new Error(text) }
  const body = await filed.json()
  if (ready) {
    const marked = await fetch(`${base}/api/asks/${body.ticket}/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth}` },
      body: JSON.stringify({ ready: true }),
    })
    if (!marked.ok) { const text = await marked.text(); await daemon.close(); throw new Error(text) }
  }

  return {
    env: {
      ...process.env,
      NO_COLOR: '1',
      UNBLOCK_STATE_DIR: stateDir,
      UNBLOCK_CONFIG_DIR: join(stateDir, 'config'),
      UNBLOCK_SECRET_BACKEND: 'env',
      UNBLOCK_PORT: String(daemon.port),
      UNBLOCK_AUTH: auth,
    },
    close: async () => {
      await daemon.close?.()
      rmSync(stateDir, { recursive: true, force: true })
    },
    // For tests that need to talk to the same throwaway daemon themselves (e.g.
    // to fetch a URL the TUI printed).
    base,
    auth,
    ticket: body.ticket,
  }
}
