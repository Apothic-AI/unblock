// Scenario (owner: Opus): `daemon.json` names the pid that `unblock daemon stop` and
// the supervised start both SIGTERM, so its file mode is a kill capability. It was
// written in place with the process umask, and writeFileSync's `mode` only applies to
// a file it creates — on any host where a record already existed (every host after the
// first start) it stayed 0644 and any local process could read the pid and stop the
// queue daemon. The same in-place write also let a client parse a truncated record and
// read "no daemon running". See swarm-887.
//
// This proves the three properties the fix promises, on the observable file:
//   - mode 0600 and owned by the daemon's own uid, including over a pre-existing 0644 record;
//   - the record is replaced, not rewritten in place (a rename, so the inode changes and a
//     reader can only ever see a complete record);
//   - no temporary file is left behind.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const temp = mkdtempSync(join(tmpdir(), 'unblock-pidfile-mode-'))
Object.assign(process.env, {
  UNBLOCK_STATE_DIR: temp, UNBLOCK_CONFIG_DIR: join(temp, 'config'), UNBLOCK_SECRET_BACKEND: 'env',
  UNBLOCK_SCOPING_DIR: join(temp, 'scopes'), UNBLOCK_ALEX_FEED: '0',
})
const { startDaemon } = await import('../src/daemon.js')
const file = join(temp, 'daemon.json')

test('daemon.json is 0600, owned by this user, and replaced atomically', async () => {
  // The state a real host arrives in: a record left by a previous start, created under
  // the old code and therefore world-readable.
  writeFileSync(file, `${JSON.stringify({ port: 4488, pid: 4242 })}\n`)
  chmodSync(file, 0o644)
  const before = statSync(file)

  const daemon = await startDaemon({ port: 0 })
  try {
    const after = statSync(file)
    assert.equal(after.mode & 0o777, 0o600, 'the pidfile is readable only by its owner')
    assert.equal(after.uid, process.getuid(), 'and owned by the user running the daemon')
    assert.notEqual(after.ino, before.ino, 'the record was renamed into place, not rewritten in place')
    await daemon.close()
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

test('a fresh record is complete, names this daemon, and leaves no temporary file', async () => {
  const daemon = await startDaemon({ port: 0 })
  try {
    const stat = statSync(file)
    assert.equal(stat.mode & 0o777, 0o600)
    const record = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(record.pid, process.pid)
    assert.equal(record.port, daemon.port)
    assert.equal(record.auth, readFileSync(join(temp, 'auth'), 'utf8').trim())
    assert.deepEqual(readdirSync(temp).filter((name) => name.endsWith('.tmp')), [], 'no half-written record is left behind')
    assert.equal(existsSync(file), true)
    await daemon.close()
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
