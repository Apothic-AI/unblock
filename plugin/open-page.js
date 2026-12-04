/**
 * "Open page" — a page ask in a pixel pane beside the queue.
 *
 * A page ask is an agent-authored HTML page. Reading it in the readline TUI is a
 * prose summary; answering it needs a browser. This module does the three things
 * that takes, and nothing that renders HTML itself:
 *
 *   1. resolve `pixel` (the terminal browser) — it is OPTIONAL and never
 *      installed by the product, because it is a 282 MB patched Electron plus a
 *      Chromium renderer process per page;
 *   2. decide honestly whether the terminal can do kitty graphics at all, since
 *      pixel's only useful renderer is the kitty one — its fallback is ANSI
 *      cells, and half-block ANSI of an HTML page is not a page;
 *   3. split a herdr pane and run the pixel app on the ask's own scoped URL.
 *
 * Every failure returns the URL rather than throwing into the TUI: the link is
 * always a usable answer, and a person at a keyboard must never be left with a
 * silent no-op. Rollout notes: docs/tui-open-page.md.
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { call } from './herdr.js'

const ROOT = dirname(dirname(new URL(import.meta.url).pathname))
/**
 * The entry pixel is handed. A CJS shim, not the app itself: pixel's bootstrap
 * loads its app with require(path.resolve(entry)) (dist/bootstrap.js:74), and
 * plugin/pixel-app.mjs is ESM with genuine top-level await, so require() throws
 * ERR_REQUIRE_ASYNC_MODULE before anything renders. The shim hands off through
 * dynamic import(), which works on every Node the fleet runs; relying on
 * require(esm) would depend on a Node minor. pixel-app.mjs stays the real app
 * (it is also the spike's app and what the docs reference), not a CJS rewrite.
 */
export const PIXEL_APP = join(ROOT, 'plugin', 'pixel-app.cjs')

const oneLine = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

/** A regular file. pixel's bin is a JS entry we run through node, so at the
 *  opt-in dev-install tier what matters is that it is there; a PATH hit or an
 *  explicit path still needs the executable bit, because there the shell or the
 *  operator is the one who would run it. */
function runnable(file) {
  try {
    const stat = statSync(file)
    return stat.isFile()
  } catch {
    return false
  }
}

function executable(file) {
  try {
    const stat = statSync(file)
    return stat.isFile() && Boolean(stat.mode & 0o111)
  } catch {
    return false
  }
}

/**
 * Find pixel, most explicit first:
 *
 *   $UNBLOCK_PIXEL (a path, or a command resolved on PATH)
 *   `pixel` on PATH
 *   <plugin root>/node_modules/.bin/pixel, the opt-in dev install
 *   absent — which is the DEFAULT state, and not an error
 *
 * Returns `{ path, source }`, or `{ path: null, source, reason }` when absent.
 * Nothing here installs, runs npx, or touches the network.
 */
export function resolvePixel({ env = process.env, root = ROOT, canRun = executable } = {}) {
  const explicit = oneLine(env.UNBLOCK_PIXEL)
  if (explicit) {
    // A path is taken as given; a bare name is a command, so it is resolved on PATH.
    const found = explicit.includes('/')
      ? (canRun(explicit) ? explicit : null)
      : onPath(explicit, env, canRun)
    return found
      ? { path: found, source: 'UNBLOCK_PIXEL' }
      : { path: null, source: 'UNBLOCK_PIXEL', reason: `UNBLOCK_PIXEL=${explicit} is not an executable` }
  }
  const found = onPath('pixel', env, canRun)
  if (found) return { path: found, source: 'PATH' }
  const local = join(root, 'node_modules', '.bin', 'pixel')
  if (runnable(local)) return { path: local, source: 'node_modules' }
  return { path: null, source: 'absent', reason: 'pixel is not installed' }
}

function onPath(command, env, canRun) {
  if (command.includes('/')) return canRun(command) ? command : null
  for (const dir of String(env.PATH || '').split(':')) {
    if (!dir) continue
    const candidate = join(dir, command)
    if (canRun(candidate)) return candidate
  }
  return null
}

/**
 * The module file pixel's app should import.
 *
 * The shipped app imports `@zenbu-labs/pixel` by name, which resolves when the
 * package sits in this plugin's own node_modules. A global install cannot be
 * found that way, so we also hand the app an absolute entry path derived from
 * where the binary we found actually lives (<...>/node_modules/.bin/pixel →
 * <...>/node_modules/@zenbu-labs/pixel). Undefined when that cannot be read;
 * the app then falls back to the bare specifier.
 */
export function pixelModuleEntry(pixelPath, { read = readFileSync, exists = existsSync } = {}) {
  if (!pixelPath) return undefined
  try {
    const pkgDir = join(dirname(dirname(pixelPath)), '@zenbu-labs', 'pixel')
    const manifest = join(pkgDir, 'package.json')
    if (!exists(manifest)) return undefined
    const pkg = JSON.parse(read(manifest, 'utf8'))
    const exported = typeof pkg.exports === 'string'
      ? pkg.exports
      : pkg.exports?.['.'] ?? pkg.exports?.['./'] ?? undefined
    const entry = typeof exported === 'string'
      ? exported
      : exported?.import ?? exported?.node ?? exported?.default ?? pkg.module ?? pkg.main
    if (!entry) return undefined
    const file = isAbsolute(entry) ? entry : join(pkgDir, entry)
    return exists(file) ? file : undefined
  } catch {
    return undefined
  }
}

/**
 * herdr's config file. `HERDR_CONFIG_DIR` is not a herdr variable — it is an
 * override this plugin and its tests use, documented in docs/tui-open-page.md;
 * otherwise herdr's own XDG rule applies.
 */
export function herdrConfigFiles({ env = process.env, home = homedir() } = {}) {
  const dir = env.HERDR_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(home, '.config'), 'herdr')
  return [join(dir, 'config.toml')]
}

/**
 * `kitty_graphics` out of herdr's TOML, resolved the way herdr resolves it.
 *
 * herdr 0.9.5 (`Config::kitty_graphics_enabled`, src/config.rs):
 *
 *     self.terminal.kitty_graphics          // stable key, wins
 *         .or(self.experimental.kitty_graphics)  // deprecated compat key
 *         .unwrap_or(true)                  // default: enabled
 *
 * So `[experimental] kitty_graphics` is still a statement herdr honours — it is
 * a deprecated compatibility key, not an ignored one (`ExperimentalConfig`'s own
 * field comment says so, and herdr's shipped config reference lists it under
 * that description). `[terminal]` takes precedence when both are set, wherever
 * each appears in the file.
 *
 * Deliberately a scanner, not a TOML parser: the value is one boolean in two
 * known tables, the plugin has no dependencies, and a scanner that only
 * understands `[table]` headers and `key = bool` cannot be tricked into
 * inventing a value. A key under any other header is not herdr's switch.
 *
 * Returns `{ value, file, section }`; `section` names the table that supplied
 * the value ("terminal" or "experimental") so a reason can say which one.
 */
export function kittyGraphicsSwitch(files, { read = readFileSync } = {}) {
  for (const file of files) {
    let text
    try {
      text = read(file, 'utf8')
    } catch {
      continue
    }
    let table = ''
    let stable
    let compat
    for (const raw of String(text).split('\n')) {
      const line = raw.replace(/#.*$/, '').trim()
      if (!line) continue
      const header = /^\[+([^\]]+)\]/.exec(line)
      if (header) {
        table = header[1].trim().toLowerCase()
        continue
      }
      const pair = /^([A-Za-z0-9_.-]+)\s*=\s*(true|false)$/i.exec(line)
      if (!pair || pair[1].toLowerCase() !== 'kitty_graphics') continue
      const value = pair[2].toLowerCase() === 'true'
      if (table === 'terminal' && stable === undefined) stable = value
      else if (table === 'experimental' && compat === undefined) compat = value
    }
    if (stable !== undefined) return { value: stable, file, section: 'terminal' }
    if (compat !== undefined) return { value: compat, file, section: 'experimental' }
  }
  return { value: undefined, file: undefined, section: undefined }
}

/**
 * Terminals that speak the kitty graphics protocol, by the markers they leave in
 * the environment. This is evidence, not a guess: each of these is set by a
 * terminal that implements the protocol (or by herdr when it is forwarding).
 */
const GRAPHICS_MARKERS = [
  ['KITTY_GRAPHICS_ENABLED', (value) => /^(1|true|yes|on)$/i.test(value), 'KITTY_GRAPHICS_ENABLED'],
  ['KITTY_WINDOW_ID', (value) => Boolean(value), 'KITTY_WINDOW_ID'],
  ['WEZTERM_PANE', (value) => Boolean(value), 'WEZTERM_PANE (WezTerm)'],
  ['GHOSTTY_RESOURCES_DIR', (value) => Boolean(value), 'GHOSTTY_RESOURCES_DIR (Ghostty)'],
]

/**
 * Is there evidence that the terminal this pane is in can render a pixel page?
 *
 * This is an EXPLANATION helper now, not a gate. The TUI attempts the pane
 * whenever pixel is present and lets `verifyPaneRunning` find out whether it
 * loaded, because "cannot tell" is the normal answer inside herdr (see below)
 * and refusing on it made `o` a dead end on a terminal that can never satisfy
 * it. This function's verdict is used after a failed attempt — to say whether
 * the failure is explained by the terminal — and `$UNBLOCK_KITTY_GRAPHICS` stays
 * a supported override so an operator can assert either direction.
 *
 * Evidence, in order:
 *   $UNBLOCK_KITTY_GRAPHICS=1|0   an explicit statement from the operator
 *   herdr `kitty_graphics = false`   herdr will not forward images, whatever
 *                                 the outer terminal can do → NO (stable
 *                                 `[terminal]` first, deprecated
 *                                 `[experimental]` compatibility key second)
 *   a kitty-graphics terminal marker in the environment → YES
 *   anything else → NO, with the reason ("cannot tell")
 *
 * herdr 0.9.5 does not expose terminal capability over its RPC (checked:
 * `herdr api schema`, 103 methods, no capability call) and does not pass the
 * outer terminal's identity into panes (measured: TERM=xterm-256color,
 * TERM_PROGRAM=herdr, no KITTY_*), so a marker can only arrive when the
 * operator exports one. docs/tui-open-page.md says so in the operator's words.
 */
export function kittyGraphics({ env = process.env, files } = {}) {
  const override = oneLine(env.UNBLOCK_KITTY_GRAPHICS)
  if (/^(1|true|yes|on)$/i.test(override)) {
    return { supported: true, reason: 'UNBLOCK_KITTY_GRAPHICS=1' }
  }
  if (/^(0|false|no|off)$/i.test(override)) {
    return { supported: false, reason: 'UNBLOCK_KITTY_GRAPHICS=0' }
  }
  const config = kittyGraphicsSwitch(files ?? herdrConfigFiles({ env }))
  if (config.value === false) {
    const where = config.section === 'experimental'
      ? `experimental.kitty_graphics = false (deprecated key; ${config.file})`
      : `terminal.kitty_graphics = false (${config.file})`
    return { supported: false, reason: `herdr ${where}` }
  }
  // TERM is the last mark of a kitty-graphics terminal that does not export one
  // of the variables above (xterm-kitty, and kits that keep the name).
  if (/kitty/i.test(String(env.TERM || ''))) {
    return { supported: true, reason: `TERM=${env.TERM}` }
  }
  for (const [name, test, label] of GRAPHICS_MARKERS) {
    if (test(oneLine(env[name]))) return { supported: true, reason: label }
  }
  return { supported: false, reason: `cannot tell — no kitty-graphics marker (TERM=${env.TERM || 'unset'})` }
}

/** The desktop's own opener, most explicit first: `open` is macOS, and
 *  `gio open` is the GLib/GNOME call that works where `xdg-open` is absent. */
const BROWSER_OPENERS = [
  ['xdg-open', []],
  ['open', []],
  ['gio', ['open']],
]

/**
 * Open the page in the operator's own browser.
 *
 * The pane is the good path — a page ask is answerable in a pixel pane beside
 * the queue. It is not always a *reachable* path: pixel is optional, and kitty
 * graphics is a property of the OUTER terminal that a herdr pane cannot see, so
 * a terminal that will never implement the protocol (GNOME Terminal, the only
 * emulator on this host) can only ever get "cannot tell". Printing the URL and
 * stopping there is a dead end on such a terminal: nothing opens, and a URL
 * wrapped across a narrow footer is not even copyable.
 *
 * So this is an ADDITIONAL path, never a replacement — the pane is still taken
 * whenever pixel and kitty graphics are both there. All this says is "open the
 * same ticket-scoped URL in the browser this desktop already has".
 *
 * Order, most explicit first:
 *
 *   $UNBLOCK_BROWSER   a command word, arguments allowed (the seam a test or an
 *                      operator uses to name a browser the list cannot guess)
 *   xdg-open           the Linux desktop opener
 *   open               macOS
 *   gio open           the GLib/GNOME fallback where xdg-open is absent
 *
 * Spawned detached with stdio ignored and never awaited: a browser that takes
 * two seconds to paint must not stall the TUI, and one that will never appear
 * must not throw into it. The answer is `{ ok, via, error }` and it describes
 * the launch, not the browser's own health.
 *
 * On Linux with neither DISPLAY nor WAYLAND_DISPLAY there is no session to open
 * anything into, so nothing is spawned and the reason comes back instead of a
 * command that is certain to fail.
 */
export function openInBrowser(url, { env = process.env, platform = process.platform, spawnFn = spawn } = {}) {
  const target = oneLine(url)
  if (!target) return { ok: false, via: null, error: 'no page URL' }

  // An explicit statement wins, and it is the one tier that does not depend on
  // what this machine happens to have installed.
  const override = oneLine(env.UNBLOCK_BROWSER)
  if (override) {
    const [command, ...args] = override.split(/\s+/)
    const found = onPath(command, env, executable)
    if (!found) {
      return { ok: false, via: 'UNBLOCK_BROWSER', error: `UNBLOCK_BROWSER=${override} is not an executable` }
    }
    return launchBrowser(found, args, target, { env, spawnFn, via: 'UNBLOCK_BROWSER' })
  }

  if (platform === 'linux' && !oneLine(env.DISPLAY) && !oneLine(env.WAYLAND_DISPLAY)) {
    return {
      ok: false,
      via: null,
      error: 'no graphical session (DISPLAY and WAYLAND_DISPLAY are both unset)',
    }
  }

  const missing = []
  for (const [command, args] of BROWSER_OPENERS) {
    const found = onPath(command, env, executable)
    if (!found) {
      missing.push(command)
      continue
    }
    return launchBrowser(found, args, target, { env, spawnFn, via: [command, ...args].join(' ') })
  }
  return { ok: false, via: null, error: `no browser opener on PATH (tried ${missing.join(', ')})` }
}

/**
 * Start the opener and walk away.
 *
 * A browser that disappears between the PATH lookup and the exec reports ENOENT
 * asynchronously, and an unhandled 'error' event would take the TUI down with
 * it, so the handler is attached here and the child is unreferenced: nothing in
 * this process waits for, or is held open by, a browser.
 */
function launchBrowser(command, args, url, { env, spawnFn, via }) {
  try {
    const child = spawnFn(command, [...args, url], { detached: true, stdio: 'ignore', env })
    child?.on?.('error', () => {})
    child?.unref?.()
    return { ok: true, via, error: null }
  } catch (error) {
    return { ok: false, via, error: error?.message || String(error) }
  }
}

/** POSIX single-quote a shell word. Sending a URL into a pane is sending it
 *  through a shell, and a URL is user-visible text, not a trusted token. */
export function shellQuote(word) {
  const text = String(word)
  if (text === '') return "''"
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`
}

/**
 * The command line the split pane runs: this node, pixel's bin, the app, then
 * `--` and the page URL (the spike's invocation, unchanged).
 */
export function pixelCommand({ node = process.execPath, pixel, app = PIXEL_APP, url, moduleEntry }) {
  const argv = [node, pixel, app, '--', url]
  const env = moduleEntry ? [`UNBLOCK_PIXEL_MODULE=${shellQuote(moduleEntry)}`] : []
  return [...env, ...argv.map(shellQuote)].join(' ')
}

/**
 * Wait for the split pane's shell to say something.
 *
 * `pane.split` returns as soon as the pane exists; the shell inside it may not
 * have drawn its prompt yet, and text sent before the line discipline is live is
 * echoed into a terminal nobody is reading. `herdr pane run` handles this
 * readiness itself; talking to the RPC directly means we have to. Best effort:
 * after ~2.5 s we send anyway, because a slow prompt is not a reason to lose the
 * command — the pane is right there and the human can press Enter.
 */
async function waitForPaneReady({ rpc, paneId, attempts = 12, pause }) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const read = await rpc('pane.read', { pane_id: paneId, source: 'recent', lines: 5 })
      const text = typeof read === 'string'
        ? read
        : read?.text ?? (Array.isArray(read?.lines) ? read.lines.join('\n') : '')
      if (String(text).trim()) return true
    } catch {
      // A read the server refuses (too new a pane, no scrollback yet) is not a
      // reason to fail the open: keep waiting, then send regardless.
    }
    await pause()
  }
  return false
}

/** How many 200 ms probes the post-send verification may make. Seven keeps the
 *  worst case (a pane that says nothing) just under the 1.5 s the happy path is
 *  allowed to add. */
export const PANE_VERIFY_ATTEMPTS = 7

/** What a dead pixel leaves in the pane. A merely slow page has none of these. */
const CRASH_MARKERS = [
  /pixel crashed[^\n]*/i,
  // pixel running with its ANSI cell renderer: it says so itself, in the words
  // "degraded renderer \"cells\" — this terminal cannot show a page". A
  // half-block render of an HTML page is not a page, so a pane showing one is a
  // failed open — this is the failure detected on the terminal, replacing the
  // guess the visual gate used to make before trying.
  /degraded renderer[^\n]*/i,
  /ERR_[A-Z_]{3,}[^\n]*/,
  /require\(\) cannot be used[^\n]*/i,
  /Cannot find module[^\n]*/i,
  /SyntaxError:[^\n]*/,
]

/** The one-line reason a crashed pane shows, or null. */
export function paneCrashReason(text) {
  const source = String(text ?? '')
  for (const marker of CRASH_MARKERS) {
    const hit = marker.exec(source)
    if (hit) return oneLine(hit[0]) || 'pixel exited before it rendered'
  }
  return null
}

/**
 * Is pixel actually running in the pane we just typed into?
 *
 * `pane.send_input` succeeding only means the bytes reached the PTY; the
 * measured defect was five "successful" opens that each died a second later
 * with ERR_REQUIRE_ASYNC_MODULE, leaving a dead pane and no URL anywhere.
 *
 * Evidence, in order, per probe:
 *   pane.process_info foreground process running our app   → alive, done
 *   pane.read shows pixel's own report line                → alive, done
 *   pane.read shows a crash marker                         → dead, with the reason
 *   neither, with the shell still in front                 → slow, keep probing
 *
 * The asymmetry is deliberate: a crash is concluded only from positive evidence
 * (the banner, or a foreground pixel that then disappeared). A pane that simply
 * has not started yet is not a crash, and is left alone rather than killed on a
 * guess — the human can still act on it.
 */
export async function verifyPaneRunning({ rpc, paneId, app = PIXEL_APP, pause, attempts = PANE_VERIFY_ATTEMPTS } = {}) {
  const appName = String(app).split('/').pop()
  let sawProcessInfo = false
  for (let i = 0; i < attempts; i += 1) {
    try {
      const answer = await rpc('pane.process_info', { pane_id: paneId })
      const info = answer?.process_info ?? answer
      if (Array.isArray(info?.foreground_processes)) {
        sawProcessInfo = true
        const running = info.foreground_processes.some((proc) => {
          const line = [
            proc?.cmdline,
            Array.isArray(proc?.argv) ? proc.argv.join(' ') : '',
            proc?.argv0,
          ].filter(Boolean).join(' ')
          return appName ? line.includes(appName) : false
        })
        if (running) return { alive: true, reason: 'pixel is running' }
      }
    } catch {
      // No process-info on this herdr, or the pane is too new. The read is the
      // fallback; an unanswered probe is not a reason to fail the open.
    }
    try {
      const read = await rpc('pane.read', { pane_id: paneId, source: 'recent', lines: 30 })
      const text = typeof read === 'string'
        ? read
        : read?.text ?? (Array.isArray(read?.lines) ? read.lines.join('\n') : '')
      const crash = paneCrashReason(text)
      if (crash) return { alive: false, reason: crash }
      // pixel's own report line is proof the app got past the import that used
      // to kill it; no need to wait out the rest of the window.
      if (/\[unblock\] (?:info|page|key)\b/.test(text)) return { alive: true, reason: 'pixel reported in' }
    } catch {
      // A refused read is not evidence either way.
    }
    await pause()
  }
  return {
    alive: true,
    reason: sawProcessInfo ? 'no crash reported' : 'the pane did not report process state',
  }
}

/**
 * Split the calling pane and run pixel in it.
 *
 * `pane.split` is herdr's own RPC (found in `herdr api schema`, params
 * PaneSplitParams; the CLI is `herdr pane split`, which returns `.result.pane`).
 * Its response is the new pane; `pane.send_input` then types the command and
 * presses Enter, which is what `herdr pane run` does.
 *
 * Sending the command is not the same as rendering the page: the measured
 * swarm-swk failure was five opens that each "succeeded", then died a second
 * later. So after the send this waits, briefly and boundedly, for evidence that
 * pixel is actually the pane's foreground process. If it died, the pane is
 * closed (the same path a failed send uses) and the caller gets `ok: false` with
 * the reason — so the TUI prints the link and what went wrong instead of leaving
 * a dead pane and no URL anywhere.
 *
 * Returns `{ ok: true, paneId }` or `{ ok: false, error }` — never throws, so the
 * caller can always fall back to printing the URL.
 */
export async function openPagePane({
  url,
  pixel,
  cwd,
  paneId = process.env.HERDR_PANE_ID,
  direction = 'right',
  app = PIXEL_APP,
  node = process.execPath,
  rpc = call,
  closePane = true,
  pause = () => new Promise((resolve) => setTimeout(resolve, 200)),
  verifyAttempts = PANE_VERIFY_ATTEMPTS,
} = {}) {
  if (!url) return { ok: false, error: 'no page URL' }
  if (!pixel) return { ok: false, error: 'pixel is not installed' }
  let opened
  try {
    opened = await rpc('pane.split', {
      direction,
      target_pane_id: paneId || null,
      cwd: cwd || null,
      focus: false,
    })
  } catch (error) {
    return { ok: false, error: error?.message || String(error) }
  }
  const newPane = opened?.pane?.pane_id ?? opened?.pane_id ?? opened?.split?.pane?.pane_id
  if (!newPane) return { ok: false, error: 'herdr pane.split returned no pane id' }
  await waitForPaneReady({ rpc, paneId: newPane, pause })
  const command = pixelCommand({ node, pixel, app, url, moduleEntry: pixelModuleEntry(pixel) })
  try {
    await rpc('pane.send_input', { pane_id: newPane, text: command, keys: ['Enter'] })
  } catch (error) {
    // A shell pane with nothing in it is worse than no pane: close it and let
    // the caller print the link.
    if (closePane) await rpc('pane.close', { pane_id: newPane }).catch(() => {})
    return { ok: false, error: error?.message || String(error), paneId: newPane }
  }
  let verdict
  try {
    verdict = await verifyPaneRunning({ rpc, paneId: newPane, app, pause, attempts: verifyAttempts })
  } catch (error) {
    // Verification is best-effort by design: a herdr that cannot answer must
    // not turn a working pane into a failed open.
    verdict = { alive: true, reason: error?.message || String(error) }
  }
  if (!verdict.alive) {
    if (closePane) await rpc('pane.close', { pane_id: newPane }).catch(() => {})
    return { ok: false, error: verdict.reason, paneId: newPane, command }
  }
  return { ok: true, paneId: newPane, command }
}

/** The one-line hint printed when pixel is not installed. It names the command
 *  a human may run; the product never runs it. */
export function pixelHint({ root = ROOT } = {}) {
  return `optional: npm i --no-save @zenbu-labs/pixel inside ${root}`
}
