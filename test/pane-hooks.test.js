import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const stateDir = mkdtempSync(join(tmpdir(), 'unblock-pane-hooks-'))
process.env.UNBLOCK_STATE_DIR = stateDir
process.env.UNBLOCK_CONFIG_DIR = join(stateDir, 'config')
process.env.UNBLOCK_SECRET_BACKEND = 'env'
const { ASK_PURPOSES } = await import('../src/schema.js')
const { startDaemon, loadOrCreateSecret } = await import('../src/daemon.js')
const { permissionVerdict } = await import('../hooks/lib.js')
const auth = loadOrCreateSecret()

// Run the real hook boundary asynchronously so the in-process daemon can reply.
function hook(name, input, overrides = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [`hooks/${name}.js`], {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, HERDR_PANE_ID: 'test:p1', HERDR_SOCKET_PATH: join(stateDir, 'missing.sock'), ...overrides },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    child.stdout.on('data', (data) => { stdout += data })
    child.stderr.on('data', () => {})
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout }))
    child.stdin.end(JSON.stringify(input))
  })
}

const question = (questionText = 'Which approach works?') => ({
  cwd: '/workspace/house', hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion',
  tool_input: { questions: [{ question: questionText, header: 'Approach', multiSelect: false, options: [
    { label: 'First', description: 'Try this' }, { label: 'Second (Recommended)', description: 'Prefer this' },
  ] }] },
})

const permission = (command) => ({
  cwd: '/workspace/house', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command },
})

async function json(base, path) {
  const response = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${auth}` } })
  return response.json()
}

function ticket(result) {
  assert.equal(result.code, 0)
  const decision = JSON.parse(result.stdout).hookSpecificOutput
  assert.equal(decision.permissionDecision, 'deny')
  assert.match(decision.permissionDecisionReason, /ub_[a-z0-9]+/)
  return decision.permissionDecisionReason.match(/ub_[a-z0-9]+/)[0]
}
test('a watcher acts only on the verdict its ask purpose allows', () => {
  assert.equal(permissionVerdict({ purpose: 'permission', answers: { verdict: 'allow_once' } }), 'allow_once')
  assert.equal(permissionVerdict({ purpose: 'permission', answers: { decision: 'allow_once' } }), undefined)
  assert.equal(permissionVerdict({ purpose: 'decision', answers: { decision: 'deny' } }), 'deny')
  assert.equal(permissionVerdict({ purpose: 'question', answers: { decision: 'allow_once' } }), undefined)
  assert.equal(permissionVerdict({ purpose: 'permission', answers: { verdict: 'always' } }), undefined)
})
