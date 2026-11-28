// "Open page" — a page ask's own URL in a pixel pane beside the queue.
//
// The three constraints this file exists to hold:
//   * pixel is OPTIONAL and resolved on demand: no dependency, no install, no
//     npx, and package.json's bytes do not move;
//   * a terminal that cannot do kitty graphics gets the LINK, never a
//     half-block ANSI render of an HTML page;
//   * the pane is split through herdr's own RPC, on the ask's ticket-scoped URL.
//
// The last three tests drive the real TUI in a pty against a throwaway daemon and
// a fake herdr socket (the same shape herdr speaks: one JSON-RPC request per
// connection, replied to, then closed). Nothing outside the temp dirs is touched.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  PIXEL_APP, herdrConfigFiles, kittyGraphics, kittyGraphicsSwitch, openPagePane,
  pixelCommand, pixelModuleEntry, resolvePixel, shellQuote,
} from '../plugin/open-page.js'
import { bootFixtureDaemon } from './helpers/tui-fixture.mjs'

const ROOT = new URL('..', import.meta.url).pathname
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const dir = () => mkdtempSync(join(tmpdir(), 'unblock-open-page-'))
// The launcher's post-send verification window is bounded at 200 ms x 7. Pin the
// number here so a change that lengthens the happy path fails this file.
const VERIFY_POLLS = 7

// ---------------------------------------------------------------- unit tests

test('pixel resolves in the documented order, and absent is a normal answer', () => {
  const bin = join(dir(), 'pixel')
  writeFileSync(bin, '#!/usr/bin/env node\n', { mode: 0o755 })
  const root = dir()

  // 1. UNBLOCK_PIXEL wins, whether it names a path or a command on PATH.
  assert.deepEqual(
    resolvePixel({ env: { UNBLOCK_PIXEL: bin, PATH: '' }, root }),
    { path: bin, source: 'UNBLOCK_PIXEL' },
  )
  assert.deepEqual(
    resolvePixel({ env: { UNBLOCK_PIXEL: 'pixel', PATH: join(bin, '..') }, root }),
    { path: bin, source: 'UNBLOCK_PIXEL' },
  )

  // 2. then `pixel` on PATH
  assert.deepEqual(resolvePixel({ env: { PATH: join(bin, '..') }, root }), { path: bin, source: 'PATH' })

  // 3. then the opt-in dev install inside the plugin root
  const devRoot = dir()
  mkdirSync(join(devRoot, 'node_modules', '.bin'), { recursive: true })
  writeFileSync(join(devRoot, 'node_modules', '.bin', 'pixel'), '#!/usr/bin/env node\n', { mode: 0o755 })
  assert.deepEqual(resolvePixel({ env: { PATH: '' }, root: devRoot }), {
    path: join(devRoot, 'node_modules', '.bin', 'pixel'),
    source: 'node_modules',
  })

  // 4. absent — the default on this machine, and not an error.
  const missing = resolvePixel({ env: { PATH: '' }, root: dir() })
  assert.equal(missing.path, null)
  assert.equal(missing.source, 'absent')
  assert.match(missing.reason, /pixel is not installed/)

  // A set-but-broken override is reported as such instead of silently falling
  // through to a different pixel: the operator meant that one.
  const broken = resolvePixel({ env: { UNBLOCK_PIXEL: '/nonexistent/pixel', PATH: join(bin, '..') }, root })
  assert.equal(broken.path, null)
  assert.match(broken.reason, /not an executable/)
})

test('the pixel command is the spike invocation, quoted for a shell', () => {
  assert.equal(shellQuote('/a/b-c_d.e'), '/a/b-c_d.e')
  assert.equal(shellQuote('http://127.0.0.1:9/u/tok/api/asks/ub_1/page'), 'http://127.0.0.1:9/u/tok/api/asks/ub_1/page')
  assert.equal(shellQuote("it's"), `'it'\\''s'`)
  assert.equal(shellQuote('a b'), `'a b'`)
  assert.equal(shellQuote(''), "''")

  const command = pixelCommand({ node: '/usr/bin/node', pixel: '/opt/pixel', app: '/p/app.mjs', url: 'http://h/u/t/api/asks/x/page' })
  assert.equal(command, '/usr/bin/node /opt/pixel /p/app.mjs -- http://h/u/t/api/asks/x/page')

  // A global install needs its module path handed to the app, because the app's
  // own directory cannot resolve @zenbu-labs/pixel from there.
  const withModule = pixelCommand({
    node: '/usr/bin/node', pixel: '/opt/pixel', app: '/p/app.mjs',
    url: 'http://h/page', moduleEntry: '/opt/node_modules/@zenbu-labs/pixel/index.js',
  })
  assert.equal(
    withModule,
    "UNBLOCK_PIXEL_MODULE=/opt/node_modules/@zenbu-labs/pixel/index.js /usr/bin/node /opt/pixel /p/app.mjs -- http://h/page",
  )
})

test('the module entry is read from the install the binary belongs to', () => {
  const root = dir()
  const pkgDir = join(root, 'node_modules', '@zenbu-labs', 'pixel')
  mkdirSync(join(pkgDir, 'dist'), { recursive: true })
  mkdirSync(join(root, 'node_modules', '.bin'), { recursive: true })
  writeFileSync(join(root, 'node_modules', '.bin', 'pixel'), '#!/usr/bin/env node\n', { mode: 0o755 })
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: '@zenbu-labs/pixel', exports: { '.': { import: './dist/index.mjs' } } }))
  writeFileSync(join(pkgDir, 'dist', 'index.mjs'), 'export const createRoot = () => ({})\n')

  assert.equal(
    pixelModuleEntry(join(root, 'node_modules', '.bin', 'pixel')),
    join(pkgDir, 'dist', 'index.mjs'),
  )
  // Nothing to read: undefined, and the app falls back to the bare specifier.
  assert.equal(pixelModuleEntry(join(dir(), 'nowhere', 'pixel')), undefined)
  assert.equal(pixelModuleEntry(undefined), undefined)
})

test('herdr terminal.kitty_graphics is the switch, and only under [terminal]', () => {
  const one = (text) => {
    const file = join(dir(), 'config.toml')
    writeFileSync(file, text)
    return kittyGraphicsSwitch([file])
  }
  assert.equal(one('[terminal]\nkitty_graphics = false\n').value, false)
  assert.equal(one('[terminal]\nkitty_graphics = true\n').value, true)
  // A commented-out line is not a setting.
  assert.equal(one('[terminal]\n# kitty_graphics = false\n').value, undefined)
  // The live config on the author's machine writes the key under [experimental],
  // where herdr does not read it. Unset is the honest answer there, not `true`.
  assert.equal(one('[experimental]\nkitty_graphics = true\n').value, undefined)
  // A key of the same name in a nested table is not the switch either.
  assert.equal(kittyGraphicsSwitch([join(dir(), 'absent.toml')]).value, undefined)

  // Default location follows herdr's own XDG rule, with an explicit override
  // for tests and for a herdr installed elsewhere.
  assert.deepEqual(
    herdrConfigFiles({ env: { XDG_CONFIG_HOME: '/x' }, home: '/home/h' }),
    ['/x/herdr/config.toml'],
  )
  assert.deepEqual(
    herdrConfigFiles({ env: { HERDR_CONFIG_DIR: '/override' }, home: '/home/h' }),
    ['/override/config.toml'],
  )
})

test('kitty graphics needs evidence; "cannot tell" is unsupported', () => {
  const configFile = (text) => {
    const file = join(dir(), 'config.toml')
    writeFileSync(file, text)
    return [file]
  }
  // A pane inside herdr: TERM is normalised and no kitty marker survives.
  const paneEnv = { TERM: 'xterm-256color', TERM_PROGRAM: 'herdr' }
  const cannotTell = kittyGraphics({ env: paneEnv, files: [] })
  assert.equal(cannotTell.supported, false)
  assert.match(cannotTell.reason, /cannot tell/)

  // An explicit operator statement works in both directions.
  assert.equal(kittyGraphics({ env: { ...paneEnv, UNBLOCK_KITTY_GRAPHICS: '1' }, files: [] }).supported, true)
  assert.equal(kittyGraphics({ env: { ...paneEnv, UNBLOCK_KITTY_GRAPHICS: '0' }, files: [] }).supported, false)

  // herdr's own switch, when it is actually set, can only veto: it says herdr
  // will not forward images, whatever the outer terminal can do.
  const vetoed = kittyGraphics({ env: { ...paneEnv, UNBLOCK_KITTY_GRAPHICS: '' }, files: configFile('[terminal]\nkitty_graphics = false\n') })
  assert.equal(vetoed.supported, false)
  assert.match(vetoed.reason, /kitty_graphics = false/)
  // Unset or true is permission, not capability — no marker still means no.
  assert.equal(kittyGraphics({ env: { ...paneEnv, UNBLOCK_KITTY_GRAPHICS: '' }, files: configFile('[terminal]\nkitty_graphics = true\n') }).supported, false)

  // Evidence from a terminal that implements the protocol.
  for (const env of [
    { TERM: 'xterm-kitty' },
    { TERM: 'xterm-256color', KITTY_WINDOW_ID: '1' },
    { TERM: 'xterm-256color', KITTY_GRAPHICS_ENABLED: '1' },
    { TERM: 'xterm-256color', WEZTERM_PANE: '0' },
    { TERM: 'xterm-256color', GHOSTTY_RESOURCES_DIR: '/ghostty' },
  ]) {
    const verdict = kittyGraphics({ env: { UNBLOCK_KITTY_GRAPHICS: '', ...env }, files: [] })
    assert.equal(verdict.supported, true, JSON.stringify(env))
  }
  // iTerm2 speaks its own inline-image protocol, not kitty's: no false positive.
  assert.equal(kittyGraphics({ env: { TERM: 'xterm-256color', TERM_PROGRAM: 'iTerm.app', UNBLOCK_KITTY_GRAPHICS: '' }, files: [] }).supported, false)
})

test('the split is herdr pane.split + pane.send_input, on the exact URL', async () => {
  const calls = []
  const rpc = async (method, params) => {
    calls.push({ method, params })
    if (method === 'pane.split') return { pane: { pane_id: 'w1:p9' } }
    if (method === 'pane.read') return { text: '~ $' }
    if (method === 'pane.process_info') {
      return { process_info: { pane_id: 'w1:p9', shell_pid: 1, foreground_processes: [
        { pid: 4242, name: 'node', cmdline: '/usr/bin/node /opt/pixel /p/app.mjs -- http://h/u/t/api/asks/x/page' },
      ] } }
    }
    return {}
  }
  const url = 'http://127.0.0.1:4321/u/tok/api/asks/ub_abc/page'
  const result = await openPagePane({
    url, pixel: '/opt/pixel', cwd: '/w', paneId: 'w1:p1', app: '/p/app.mjs', node: '/usr/bin/node', rpc,
    pause: async () => {},
  })
  assert.equal(result.ok, true)
  assert.equal(result.paneId, 'w1:p9')
  // The shell in the new pane has to be drawn before text is typed into it, so a
  // read sits between the split and the command (`herdr pane run` does the same).
  // After the send, one process-info call proves pixel is the foreground process:
  // sending input is not the same thing as rendering the page.
  assert.deepEqual(calls, [
    { method: 'pane.split', params: { direction: 'right', target_pane_id: 'w1:p1', cwd: '/w', focus: false } },
    { method: 'pane.read', params: { pane_id: 'w1:p9', source: 'recent', lines: 5 } },
    { method: 'pane.send_input', params: { pane_id: 'w1:p9', text: '/usr/bin/node /opt/pixel /p/app.mjs -- ' + url, keys: ['Enter'] } },
    { method: 'pane.process_info', params: { pane_id: 'w1:p9' } },
  ])
  // The shipped pixel app is what runs unless a caller says otherwise: a CJS
  // shim, because pixel's own bootstrap loads the app with require() and the
  // real app is ESM with top-level await.
  assert.equal(PIXEL_APP.endsWith('/plugin/pixel-app.cjs'), true)
})

test('a cold pane is waited for, a silent one is still used', async () => {
  const reads = []
  const readsThenPrompt = async (method) => {
    if (method === 'pane.split') return { pane: { pane_id: 'w1:p9' } }
    if (method === 'pane.read') {
      reads.push(reads.length)
      // Empty until the shell draws; a read that fails outright is also fine.
      if (reads.length === 1) return { text: '' }
      if (reads.length === 2) throw new Error('pane has no scrollback yet')
      return { text: '~ $' }
    }
    return {}
  }
  const waited = await openPagePane({
    url: 'http://h/page', pixel: '/opt/pixel', app: '/p/app.mjs', node: '/usr/bin/node',
    rpc: readsThenPrompt, pause: async () => {},
  })
  assert.equal(waited.ok, true)
  // 3 reads before the send, then the bounded verification window's reads.
  assert.equal(reads.length, 3 + VERIFY_POLLS, 'the send waits for output, tolerating a refused read')

  // A pane that never speaks is not a failure: after the attempts, send anyway.
  let reads2 = 0
  const silent = await openPagePane({
    url: 'http://h/page', pixel: '/opt/pixel', app: '/p/app.mjs', node: '/usr/bin/node',
    rpc: async (method) => {
      if (method === 'pane.split') return { pane: { pane_id: 'w1:p9' } }
      if (method === 'pane.read') { reads2 += 1; return { text: '' } }
      return {}
    },
    pause: async () => {},
  })
  assert.equal(silent.ok, true)
  // 12 readiness reads, then 7 verification reads: both loops are bounded.
  assert.equal(reads2, 12 + VERIFY_POLLS, 'bounded: twelve readiness attempts, seven verification polls')
})

test('a failed split or command reports it, and never leaves an empty pane behind', async () => {
  const splitFails = await openPagePane({
    url: 'http://h/page', pixel: '/opt/pixel', pause: async () => {},
    rpc: async () => { throw new Error('herdr is not running') },
  })
  assert.equal(splitFails.ok, false)
  assert.match(splitFails.error, /herdr is not running/)

  // A reply without a pane id is a failure, not a pane called "undefined".
  const noPane = await openPagePane({ url: 'http://h/page', pixel: '/opt/pixel', rpc: async () => ({}), pause: async () => {} })
  assert.equal(noPane.ok, false)
  assert.match(noPane.error, /no pane id/)

  const calls = []
  const sendFails = await openPagePane({
    url: 'http://h/page', pixel: '/opt/pixel', pause: async () => {},
    rpc: async (method, params) => {
      calls.push(method)
      if (method === 'pane.split') return { pane: { pane_id: 'w1:p9' } }
      if (method === 'pane.read') throw new Error('not yet')
      throw new Error('PTY input submission is still in progress')
    },
  })
  assert.equal(sendFails.ok, false)
  assert.equal(sendFails.paneId, 'w1:p9')
  assert.equal(calls[0], 'pane.split')
  assert.equal(calls.at(-2), 'pane.send_input')
  assert.equal(calls.at(-1), 'pane.close', 'the empty pane is closed, not left behind')

  // No pixel at all: nothing is attempted, so nothing can fail halfway.
  const noPixel = await openPagePane({ url: 'http://h/page', pixel: null, rpc: async () => { throw new Error('must not be called') } })
  assert.equal(noPixel.ok, false)
  assert.match(noPixel.error, /pixel is not installed/)
})

test('the app entry is a CJS shim for the ESM app pixel cannot require', () => {
  // Measured cause of swarm-swk: pixel's bootstrap loads its app with
  // require(path.resolve(entry)), and plugin/pixel-app.mjs has genuine top-level
  // await, so every open died with ERR_REQUIRE_ASYNC_MODULE before it rendered.
  // The shim is CJS and hands off through dynamic import() — supported on every
  // Node the fleet runs, unlike require(esm), which depends on a Node minor.
  assert.equal(PIXEL_APP.endsWith('/plugin/pixel-app.cjs'), true)
  assert.ok(existsSync(PIXEL_APP), 'the CJS shim ships beside the app')
  const shim = readFileSync(PIXEL_APP, 'utf8')
  assert.match(shim, /import\(\s*['"]\.\/pixel-app\.mjs['"]\s*\)/, 'it imports the real ESM app')
  assert.match(shim, /\.catch\(/, 'and handles the import failure itself')
  assert.match(shim, /process\.exit\(1\)/, 'exiting non-zero so the pane shows a crash, not a hang')
  assert.ok(existsSync(join(ROOT, 'plugin', 'pixel-app.mjs')), 'the real app stays ESM')

  // The default launcher invocation uses the shim without a caller passing app.
  const command = pixelCommand({ node: '/usr/bin/node', pixel: '/opt/pixel', url: 'http://h/page' })
  assert.match(command, /\/plugin\/pixel-app\.cjs -- http:\/\/h\/page$/)
})

test('a pane that dies is closed, and the crash is the reason the caller prints', async () => {
  const calls = []
  let sent = false
  const crash = [
    '~ $ node /opt/pixel /p/plugin/pixel-app.cjs -- http://h/page',
    'Error [ERR_REQUIRE_ASYNC_MODULE]: require() cannot be used on an ESM graph with top-level await',
    'pixel crashed (exit code 1)',
    '~ $',
  ].join('\n')
  const result = await openPagePane({
    url: 'http://h/page', pixel: '/opt/pixel', app: '/p/plugin/pixel-app.cjs', node: '/usr/bin/node',
    pause: async () => {},
    rpc: async (method, params) => {
      calls.push({ method, params })
      if (method === 'pane.split') return { pane: { pane_id: 'w1:p9' } }
      if (method === 'pane.send_input') { sent = true; return {} }
      if (method === 'pane.read') return { text: sent ? crash : '~ $' }
      if (method === 'pane.process_info') return { process_info: { pane_id: 'w1:p9', shell_pid: 1, foreground_processes: [] } }
      return {}
    },
  })
  assert.equal(result.ok, false, 'a dead pane is a failed open, not a success')
  assert.equal(result.paneId, 'w1:p9')
  assert.match(result.error, /pixel crashed/, 'the reason names what pixel said')
  assert.ok(calls.some((call) => call.method === 'pane.close' && call.params.pane_id === 'w1:p9'),
    'the dead pane is closed, not left beside the queue')
})

test('a pane that is running pixel stays open and is not delayed', async () => {
  let pauses = 0
  const result = await openPagePane({
    url: 'http://h/page', pixel: '/opt/pixel', app: '/p/plugin/pixel-app.cjs', node: '/usr/bin/node',
    pause: async () => { pauses += 1 },
    rpc: async (method) => {
      if (method === 'pane.split') return { pane: { pane_id: 'w1:p9' } }
      if (method === 'pane.read') return { text: '~ $' }
      if (method === 'pane.process_info') {
        return { process_info: { pane_id: 'w1:p9', foreground_processes: [
          { pid: 4242, name: 'node', cmdline: '/usr/bin/node /opt/pixel /p/plugin/pixel-app.cjs -- http://h/page' },
        ] } }
      }
      return {}
    },
  })
  assert.equal(result.ok, true)
  assert.equal(pauses, 0, 'the happy path is proven on the first probe, not after a wait')
})

test('a slow start is not mistaken for a crash', async () => {
  let probes = 0
  const calls = []
  const result = await openPagePane({
    url: 'http://h/page', pixel: '/opt/pixel', app: '/p/plugin/pixel-app.cjs', node: '/usr/bin/node',
    pause: async () => {},
    rpc: async (method) => {
      calls.push(method)
      if (method === 'pane.split') return { pane: { pane_id: 'w1:p9' } }
      if (method === 'pane.read') return { text: '~ $' }
      if (method === 'pane.process_info') {
        probes += 1
        // The shell is still foreground for the first three probes: slow, not dead.
        return { process_info: { pane_id: 'w1:p9', foreground_processes: probes > 3 ? [
          { pid: 4242, name: 'node', cmdline: '/usr/bin/node /opt/pixel /p/plugin/pixel-app.cjs -- http://h/page' },
        ] : [] } }
      }
      return {}
    },
  })
  assert.equal(result.ok, true)
  assert.equal(probes, 4, 'it waited for pixel instead of closing a slow pane')
  assert.equal(calls.includes('pane.close'), false, 'no pane was closed')
})

test('package.json still declares no runtime dependency, and its bytes are unchanged', () => {
  const file = join(ROOT, 'package.json')
  const bytes = readFileSync(file)
  const pkg = JSON.parse(bytes.toString('utf8'))

  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies']) {
    assert.equal(pkg[key], undefined, `${key} must stay absent: pixel is optional and on demand`)
  }
  // vite is the pre-existing build-time dev dependency; pixel is not a dev
  // dependency either, because `npm i` must not pull a 282 MB patched Electron.
  assert.deepEqual(pkg.devDependencies, { vite: '8.2.2' })

  // Byte-level pin, recorded from the file BEFORE this feature existed. The
  // brief's test is "the file's bytes are unchanged": adding a dependency, a
  // script, or even a formatting tweak here fails this assertion on purpose.
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    '4b7a26a3f7d948d8cf1981b05b5af0c1c92e2564e4ca1e2e71e16fe436b4c013',
    'package.json changed — pixel must stay optional, out of the dependency graph',
  )
})

// --------------------------------------------------------- TUI, in a real pty

/** A herdr stand-in that speaks the real shape: one JSON-RPC request per
 *  connection, one reply, then the server closes it. Every call is recorded. */
async function fakeHerdr() {
  const socketPath = join(dir(), 'herdr.sock')
  const calls = []
  const server = net.createServer((socket) => {
    let buf = ''
    socket.on('data', (chunk) => {
      buf += chunk
      const line = buf.split('\n').find((row) => row.trim())
      if (!line) return
      let request
      try {
        request = JSON.parse(line)
      } catch {
        socket.end()
        return
      }
      const result = request.method === 'pane.split'
        ? { pane: { pane_id: 'wFAKE:p9' } }
        : request.method === 'pane.read' ? { text: '~ $' }
        : request.method === 'pane.process_info'
          ? { process_info: { pane_id: 'wFAKE:p9', shell_pid: 1, foreground_processes: [
            { pid: 4242, name: 'node', cmdline: `${process.execPath} /opt/pixel /p/plugin/pixel-app.cjs -- http://127.0.0.1/page` },
          ] } }
          : {}
      calls.push({ method: request.method, params: request.params })
      socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result })}\n`)
      socket.end()
    })
  })
  await new Promise((resolve) => server.listen(socketPath, resolve))
  return {
    path: socketPath,
    calls,
    methods: () => calls.map((call) => call.method),
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

function fakePixelBinary() {
  const file = join(dir(), 'pixel')
  writeFileSync(file, '#!/usr/bin/env node\nprocess.exit(0)\n')
  chmodSync(file, 0o755)
  return file
}

/**
 * Run the real TUI in a pty (it only renders interactively on a tty), press
 * keys, and return the final frame with ANSI stripped.
 */
async function driveTui({ env, keys }) {
  const child = spawn('script', ['-qec', 'stty cols 100 rows 46 2>/dev/null; exec node plugin/tui.js', '/dev/null'], {
    cwd: ROOT,
    env: { ...process.env, NO_COLOR: '1', TERM: 'xterm-256color', COLUMNS: '100', LINES: '46', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let out = ''
  child.stdout.on('data', (chunk) => { out += chunk })
  child.stderr.on('data', (chunk) => { out += chunk })
  await wait(1800) // first frame, after the queue loads
  for (const [key, delay] of keys) {
    child.stdin.write(key)
    await wait(delay)
  }
  child.kill('SIGTERM')
  await wait(250)
  const frame = out.split('\x1b[H\x1b[2J').filter((part) => part.trim()).pop() || out
  return frame.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '')
}

const PAGE_ASK = {
  kind: 'page', purpose: 'decision', only_you: 'judgment', project: 'open-page',
  title: 'Pick the rollout plan', why: 'Two plans, one call.',
  tried: ['I read both plans and either works technically.'],
}

/** Env for a TUI that has a herdr to talk to, a kitty-capable terminal, and a
 *  pixel binary — the whole happy path, with nothing real behind it. */
async function happyEnv({ pixel = fakePixelBinary() } = {}) {
  const herdr = await fakeHerdr()
  return {
    herdr,
    env: {
      HERDR_SOCKET_PATH: herdr.path,
      HERDR_PANE_ID: 'wTEST:p1',
      HERDR_ENV: '1',
      UNBLOCK_PIXEL: pixel,
      UNBLOCK_KITTY_GRAPHICS: '1',
      HERDR_CONFIG_DIR: dir(), // no config.toml: the override is the evidence
    },
  }
}

test('o on a page ask mints a scoped link and opens it in a split pane', async () => {
  const fixture = await bootFixtureDaemon({ ask: PAGE_ASK, ready: true, origin: { agent: 'codex', cwd: '/tmp' } })
  const { herdr, env } = await happyEnv()
  try {
    const frame = await driveTui({ env: { ...fixture.env, ...env }, keys: [['\r', 900], ['o', 1600]] })
    assert.match(frame, /o\s+open page/, 'a page ask advertises the action in its footer')

    assert.deepEqual(herdr.methods().filter((method) => method.startsWith('pane.')), ['pane.split', 'pane.read', 'pane.send_input', 'pane.process_info'])
    const split = herdr.calls.find((call) => call.method === 'pane.split')
    assert.deepEqual(split.params, { direction: 'right', target_pane_id: 'wTEST:p1', cwd: '/tmp', focus: false })

    const send = herdr.calls.find((call) => call.method === 'pane.send_input')
    assert.equal(send.params.pane_id, 'wFAKE:p9')
    assert.deepEqual(send.params.keys, ['Enter'])
    // The exact URL, on the ask's own ticket, under the minted token.
    const port = fixture.env.UNBLOCK_PORT
    const expected = new RegExp(
      `^${process.execPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\S*\\/pixel \\S*\\/plugin\\/pixel-app\\.cjs -- ` +
        `http://127\\.0\\.0\\.1:${port}/u/[A-Za-z0-9_-]+/api/asks/${fixture.ticket}/page$`,
    )
    assert.match(send.params.text, expected)

    // The URL the pane was handed is the page shell, served through the scoped
    // token — not a daemon path that would need the TUI's bearer.
    const url = send.params.text.split(' -- ')[1]
    const shell = await fetch(url)
    const shellText = await shell.text()
    assert.equal(shell.status, 200, shellText)
    assert.equal(shell.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.match(shellText, /iframe sandbox="allow-forms allow-scripts"/)

    assert.match(frame, /opened page in pane wFAKE:p9/, `footer should say what happened:\n${frame}`)
  } finally {
    await herdr.close()
    await fixture.close()
  }
})

test('o on a non-page ask does nothing at all', async () => {
  const fixture = await bootFixtureDaemon() // the wrap-test park ask: no page
  const { herdr, env } = await happyEnv()
  try {
    const frame = await driveTui({ env: { ...fixture.env, ...env }, keys: [['\r', 900], ['o', 1400]] })
    assert.deepEqual(herdr.methods().filter((method) => method.startsWith('pane.')), [], 'no split, no input')
    assert.doesNotMatch(frame, /open page/, 'no chip on an ask with no page')
    assert.doesNotMatch(frame, /\/u\/[A-Za-z0-9_-]+/, 'no link minted')
    assert.doesNotMatch(frame, /could not open|needs pixel|needs kitty/, 'and no error either')
  } finally {
    await herdr.close()
    await fixture.close()
  }
})

test('pixel absent: the footer is the URL plus the optional install, and nothing is attempted', async () => {
  const fixture = await bootFixtureDaemon({ ask: PAGE_ASK, ready: true })
  const { herdr, env } = await happyEnv()
  // Absent ON PURPOSE, and absent in a way no machine can contradict: UNBLOCK_PIXEL
  // points at a path that is not an executable, so resolution stops at the first tier.
  // The previous form (empty UNBLOCK_PIXEL plus a PATH without pixel) described an
  // absence that only held where the plugin had no dev install: with
  // node_modules/.bin/pixel present, resolution falls through to the node_modules
  // tier and legitimately finds pixel, so the test asserted the opposite of the
  // machine's state. Measured 2026-11-28: it failed identically at 871d8272a^ and at
  // HEAD with the dev install visible, and passed at both with it hidden - the
  // environment, not the code, decided the result.
  env.UNBLOCK_PIXEL = join(dir(), 'no-such-pixel')
  env.PATH = '/usr/bin:/bin'
  try {
    const frame = await driveTui({ env: { ...fixture.env, ...env }, keys: [['\r', 900], ['o', 1600]] })
    const flat = frame.replace(/\s+/g, ' ')
    assert.match(flat, new RegExp(`/u/[A-Za-z0-9_-]+/api/asks/${fixture.ticket}/page`), 'the link is the fallback')
    assert.match(flat, /npm i --no-save @zenbu-labs\/pixel/, 'and the one-line hint says how to get the pane')
    assert.match(flat, /is not an executable/, 'and it says which override made pixel absent')
    assert.deepEqual(herdr.methods().filter((method) => method.startsWith('pane.')), [], 'no pane, so no render')
  } finally {
    await herdr.close()
    await fixture.close()
  }
})

test('no kitty graphics: the link is printed and no pane is opened', async () => {
  const fixture = await bootFixtureDaemon({ ask: PAGE_ASK, ready: true })
  const { herdr, env } = await happyEnv()
  // pixel IS installed here; the terminal is what cannot do it. Nothing in the
  // environment is evidence of kitty graphics, and herdr's switch is unset, so
  // the honest answer is "cannot tell" — which is treated as unsupported.
  env.UNBLOCK_KITTY_GRAPHICS = ''
  env.HERDR_CONFIG_DIR = dir()
  try {
    const frame = await driveTui({ env: { ...fixture.env, ...env }, keys: [['\r', 900], ['o', 1600]] })
    // The footer wraps, so match it with whitespace flattened.
    const flat = frame.replace(/\s+/g, ' ')
    assert.match(flat, new RegExp(`/u/[A-Za-z0-9_-]+/api/asks/${fixture.ticket}/page`))
    assert.match(flat, /needs kitty graphics: cannot tell/)
    assert.deepEqual(herdr.methods().filter((method) => method.startsWith('pane.')), [], 'no render attempted')
  } finally {
    await herdr.close()
    await fixture.close()
  }
})
