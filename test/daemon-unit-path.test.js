// Scenario (owner: Opus): the pidfile a unit makes the daemon write must be the pidfile
// that unit says it uses. On 2026-11-10 `unblock.service` had WorkingDirectory and
// ExecStart inside a checkout scheduled for deletion, and cleaning up that directory
// killed the operator's daemon (it was a cwd-holder) and left a unit that could not start
// again. The durable half of swarm-887 is that the supervisor's fragment and the daemon
// agree on where the record lives, so a stale or repointed unit fails here instead of
// silently supervising a pidfile nobody signals.
//
// The unit lives on the host, not in the repo, so this is a read-only check that skips
// when no fragment is installed (CI, a fresh checkout). It reads the deployed
// `unblock.service`, asks the daemon's own resolver what it would write under exactly
// that environment, and compares the two paths.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

const here = dirname(new URL(import.meta.url).pathname)
const component = dirname(here)
const unitPath = process.env.UNBLOCK_UNIT_FILE ||
  join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd', 'user', 'unblock.service')

/** The `Environment=` assignments of a systemd fragment, with `%h` expanded. */
function unitEnvironment(text) {
  const env = {}
  for (const line of text.split('\n')) {
    const match = /^\s*Environment\s*=(.*)$/.exec(line)
    if (!match) continue
    for (const assignment of match[1].match(/"[^"]*"|\S+/g) ?? []) {
      const [key, ...rest] = assignment.replaceAll('"', '').split('=')
      if (key && rest.length) env[key] = rest.join('=').replaceAll('%h', homedir())
    }
  }
  return env
}

test('the installed unit supervises the same pidfile the daemon writes', (t) => {
  if (!existsSync(unitPath)) return t.skip(`no unit fragment at ${unitPath}`)
  const text = readFileSync(unitPath, 'utf8')
  const env = unitEnvironment(text)

  assert.ok(env.UNBLOCK_STATE_DIR, `${unitPath} must set UNBLOCK_STATE_DIR, so the record's location is not left to a default that can change`)

  // The daemon's own resolver, in a child, under exactly the unit's environment. Using the
  // shipped resolver rather than re-deriving the default is the point: a renamed variable or
  // an ignored flag shows up as a different path here.
  const daemonModule = pathToFileURL(join(component, 'src', 'daemon.js')).href
  const resolved = execFileSync(process.execPath, ['-e', `import(${JSON.stringify(daemonModule)}).then((m) => process.stdout.write(m.stateDir()))`], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: homedir(), ...env },
    timeout: 20000,
  }).trim()

  assert.equal(resolved, env.UNBLOCK_STATE_DIR, 'the daemon writes its record where the unit says it does')
  assert.equal(join(resolved, 'daemon.json'), join(env.UNBLOCK_STATE_DIR, 'daemon.json'))

  const execStart = /^\s*ExecStart\s*=(.*)$/m.exec(text)
  assert.ok(execStart, 'the unit starts the daemon')
  const script = execStart[1].trim().split(/\s+/).at(-1)
  assert.equal(script.slice(-'/src/daemon.js'.length), '/src/daemon.js', `ExecStart runs src/daemon.js, got ${script}`)
  assert.equal(existsSync(script), true, `ExecStart names a file that exists: ${script}`)
  // A retired checkout is gone from disk, so the existence checks above are what catch it;
  // this pins the shape so a unit pointed at some other tool's daemon.js fails loudly.
  assert.deepEqual([dirname(dirname(script)), dirname(dirname(dirname(script)))].map((p) => p.split('/').at(-1)), ['unblock', 'herdr-plugins'], 'ExecStart points at this component')

  const working = /^\s*WorkingDirectory\s*=(.*)$/m.exec(text)
  assert.ok(working, 'the unit sets WorkingDirectory')
  assert.equal(existsSync(working[1].trim()), true, `WorkingDirectory exists: ${working[1].trim()}`)
})
