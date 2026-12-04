# Open page — a page ask in a pixel pane

> Repo documentation, beside the component's source (this file is under `docs/`, which the
> package's `files` list does not include, so it is not in the npm tarball — the installed
> plugin carries the same rules in `skills/unblock/SKILL.md`). `package.json` is deliberately
> untouched by this feature.

A page ask is an agent-authored HTML page. The readline TUI can describe it, but it
cannot answer it: the page has form controls of the agent's own design, images, maybe
a chart. So the TUI offers one action on those asks:

```
 o open page
```

Press `o` on a page ask and unblock mints a **ticket-scoped** link, splits a herdr pane
beside the queue, and runs [`pixel`](https://github.com/zenbu-labs/pixel) in it on the
ask's own URL:

```
http://127.0.0.1:<port>/u/<token>/api/asks/<ticket>/page
```

That path is the page **shell** the daemon already serves: a sandboxed iframe
(`sandbox="allow-forms allow-scripts"`) around `page.html`. The human clicks the field,
types, submits — the form posts to the same forgiving submit endpoint every other page
ask uses, and the existing wake path fires. **No second submit path, no new route, no
change to how answers are recorded.**

The chip appears only on a page ask. On any other ask `o` does nothing at all: no mint,
no footer message.

## pixel is optional, and the product never installs it

`package.json` is unchanged by this feature and a test pins its bytes. There is no
`dependencies`, `optionalDependencies` or `devDependencies` entry for pixel, and no
`npx`, `npm install` or network call anywhere in the product code.

**Why not a dependency.** `@zenbu-labs/pixel` postinstalls a patched Electron: 282 MB on
disk, measured at install time during the spike. Each open page then costs a Chromium
renderer process for as long as the pane lives. The unblock plugin otherwise needs
nothing but Node's standard library, and `npm i unblockd` should not spend 282 MB on a
feature most sessions never use. So it is opt-in, per machine, by hand.

**Optional dev install**, inside the plugin root (`src/herdr-plugins/unblock/` — the
directory holding this `plugin/` and `package.json`):

```bash
npm i --no-save @zenbu-labs/pixel react     # 282 MB, ~30 s, patched Electron
```

`--no-save` is deliberate: it puts the package in `node_modules/.bin/pixel` without
writing a dependency into `package.json`. A repo-wide `npm install` removes it again;
that is fine, `o` falls back to the link.

**Resolution order** (`plugin/open-page.js`, `resolvePixel`):

| # | Where | How it is found |
|---|---|---|
| 1 | `$UNBLOCK_PIXEL` | an absolute path, or a command resolved on `PATH`; a set-but-unrunnable value is reported, not silently skipped |
| 2 | `pixel` on `PATH` | a global or system install |
| 3 | `<plugin root>/node_modules/.bin/pixel` | the opt-in dev install above |
| 4 | absent | **the default**, and not an error |

For installs outside the plugin root (cases 1 and 2), the shipped app
(`plugin/pixel-app.mjs`) cannot resolve `@zenbu-labs/pixel` by name from its own
directory, so `plugin/open-page.js` derives the module's absolute entry from where the
binary lives and passes it as `UNBLOCK_PIXEL_MODULE`.

The entry pixel is handed is `plugin/pixel-app.cjs`, a CJS shim that hands off to
`plugin/pixel-app.mjs` through dynamic `import()`. pixel's own bootstrap loads its app
with `require()` (`dist/bootstrap.js`), and `require()` cannot load an ESM graph with
top-level await — every open used to die with `ERR_REQUIRE_ASYNC_MODULE` before rendering.
The shim works on every Node the fleet runs; relying on `require(esm)` would depend on a
Node minor. The real app stays ESM.

`UNBLOCK_PIXEL_REPORT=<file>` makes the app append every key it receives, the engine
geometry it chose and every page change to that file — that is how the renderer claim
(`renderer: "kitty"`) is checked rather than assumed.

Most sessions run **without** pixel. `o` then opens the page in the operator's
browser and says so:

```
opened in your browser · http://127.0.0.1:<port>/u/<token>/api/asks/<ticket>/page
· pixel is not installed — optional: npm i --no-save @zenbu-labs/pixel inside <plugin root>
```

Nothing is rendered in the terminal, and no pane is split.

## The pane is attempted; a pane that never loaded becomes a browser open

pixel's only renderer that shows a page is the kitty graphics protocol (measured:
`renderer: "kitty"`, truecolour, precise pointer). On a terminal without it, pixel
degrades to `cells` — ANSI half-blocks. **A half-block ANSI render of an HTML page is
not a page**, and this feature must never emit one.

Predicting that before trying was a dead end. Inside a herdr pane the outer terminal
cannot be identified (§ below), so the prediction was always "cannot tell" — and on
GNOME Terminal, the only emulator on this host and one that will never implement the
protocol, "cannot tell" was permanent. Pressing `o` printed a URL and opened nothing
(measured 2026-11-30, ask `ub_vpc46q`).

So `o` **attempts the pane** whenever pixel is present, and *detects* the failure
instead of predicting it:

- the launcher already verifies the pane after starting pixel (`verifyPaneRunning`):
  pixel as the pane's foreground process, or pixel's own report line, or positive
  evidence of failure — a crash banner, an `ERR_*`, or pixel's own
  `degraded renderer "cells" — this terminal cannot show a page`;
- a pane that failed verification is **closed**, so a half-block render is never left
  beside the queue;
- the page is then opened in the operator's browser (next section), and the footer says
  both things: `opened in your browser · <url>` and
  `no kitty graphics detected — for the in-pane view use Kitty, Ghostty or WezTerm`,
  with the plain URL kept as the last resort.

`kittyGraphics()` survives as an *explanation* of that failure, and
`$UNBLOCK_KITTY_GRAPHICS` as an optional override — never a prerequisite. There is no
test that requires the override for the feature to work, and no environment variable
anyone must export before `o` does something.

## The browser fallback

`openInBrowser(url, { env, spawnFn })` in `plugin/open-page.js` returns
`{ ok, via, error }` and never throws. Resolution order, most explicit first:

| # | Opener | Notes |
|---|---|---|
| 1 | `$UNBLOCK_BROWSER` | a command word; arguments are allowed and go before the URL (the test seam) |
| 2 | `xdg-open` | the Linux desktop opener |
| 3 | `open` | macOS |
| 4 | `gio open` | the GLib/GNOME fallback where `xdg-open` is absent |

The opener is spawned **detached** with `stdio: 'ignore'` and unref'd, and nothing
waits for it: a browser that takes seconds to paint must not stall the TUI, and a
browser that will never appear must not throw into it. On Linux with neither `DISPLAY`
nor `WAYLAND_DISPLAY` nothing is spawned at all — there is no session to open into, and
the reason becomes the footer's answer instead of a command that is certain to fail.

### herdr's switch: `kitty_graphics`

herdr 0.9.5 resolves the switch in this order (`Config::kitty_graphics_enabled`,
`src/config.rs`):

1. `[terminal] kitty_graphics` — the stable key, and the one to write;
2. `[experimental] kitty_graphics` — a **deprecated compatibility key that is still read**;
3. otherwise the default, **enabled**.

```toml
[terminal]
# Render pane images in Kitty graphics-compatible outer terminals.
kitty_graphics = true
```

- **Location:** `~/.config/herdr/config.toml`, i.e. `${XDG_CONFIG_HOME:-~/.config}/herdr/config.toml`.
  unblock also honours `HERDR_CONFIG_DIR` (its own variable, not herdr's) to point at a
  different herdr config directory — used by the tests, useful for an unusual install.
- **Default when unset: enabled.** `herdr --default-config` prints `# kitty_graphics = true`
  under `[terminal]`, so an unset key means herdr will forward pane images. (Measured on
  herdr 0.9.5.)
- **It is read once at startup.** herdr logs
  `terminal.kitty_graphics changes require restarting Herdr; kept current setting` — editing
  the file does not take effect in a running server. The message names the stable key even
  when the `[experimental]` compatibility key supplied the change, because it reports the
  resolved value, not the line you edited.
- **`[terminal]` wins when both are set**, wherever each appears in the file: `[terminal]`
  true + `[experimental]` false is enabled. Prefer `[terminal]` anyway — the
  `[experimental]` form is documented by herdr as deprecated, so it is the one that can
  disappear.
- **The `[experimental]` key is `kitty_graphics` too**, and only that table and
  `[terminal]` supply it: a `kitty_graphics` under any other header is not the switch.

`plugin/open-page.js` reads the key (`kittyGraphicsSwitch`) with herdr's resolution and
precedence — as a scanner, not a TOML parser: it tracks `[table]` headers and `key = bool`
pairs, so a key under an unrelated header cannot be mistaken for the switch.

**Correction, 2026-12-04.** This section used to say "Only `[terminal]` counts … herdr does
not read `[experimental]`", and the scanner ignored that table to match. That was wrong for
herdr 0.9.5 (and the live config it was written about has `[experimental] kitty_graphics =
true`, which herdr *does* honour). Measured against the installed 0.9.5 binary with
`herdr config check` on a temporary `XDG_CONFIG_HOME`: `[experimental] kitty_graphics = "yes"`
fails with `invalid type: string "yes", expected a boolean`, while an unknown key in the same
table is only `unknown config key …; ignoring key` — so the field is declared and parsed.
herdr's shipped config reference lists `experimental.kitty_graphics` as "Deprecated
compatibility key for terminal.kitty_graphics … terminal.kitty_graphics takes precedence",
and its reload path treats an invalid `[experimental]` section as invalidating the graphics
decision when only that key supplies it (`src/app/mod.rs`). The live value being `true`
looks like it "does nothing" because `true` is also the default; the setting is honoured,
it just agrees with it.

### What the key means now

`kitty_graphics = false` is a hard **no** (herdr will not forward images, whatever the
terminal can do), so it is reported as the reason a pane failed. `true` or unset is only
*permission*: it says nothing about the outer terminal. The evidence `kittyGraphics()`
reads, in order:

1. `$UNBLOCK_KITTY_GRAPHICS=1` — an explicit statement from the operator (also `0` to force off);
2. otherwise a marker from a terminal that implements the protocol: `TERM` containing `kitty`
   (`xterm-kitty`), `KITTY_WINDOW_ID`, `KITTY_GRAPHICS_ENABLED=1`, `WEZTERM_PANE`,
   `GHOSTTY_RESOURCES_DIR`;
3. otherwise **"cannot tell"**, which is the normal answer and no longer refuses anything:
   the pane is attempted, and the verdict only explains a failed attempt.

That last rule is why the attempt matters. herdr 0.9.5 exposes **no** terminal-capability
query: `herdr api schema --json` (re-checked 2026-11-30) has one capability schema,
`ServerCapabilities`, and its seven fields are all daemon concerns
(`detached_server_daemon`, `endpoint_protocol_generation`, `health_check`,
`live_handoff`, `reporter_pid_session`, `ssh_agent_registration`,
`surface_interest`) — nothing about the terminal in front of the pane, and `pane.list`
has no graphics field. Nor does herdr pass the outer terminal's identity into panes:
measured in a herdr pane on this machine, `TERM=xterm-256color`, `TERM_PROGRAM=herdr`,
`COLORTERM=truecolor`, and no `KITTY_*`/`GHOSTTY_*`/`WEZTERM_*` variable at all. From
inside a pane the capability is genuinely unknowable, so nothing here guesses — it tries
and checks.

**The override is optional.** Exporting it is still supported and still wins:

```bash
export UNBLOCK_KITTY_GRAPHICS=1      # assert "this terminal can", without evidence
export UNBLOCK_KITTY_GRAPHICS=0      # assert "this terminal cannot"
```

It is never required: `o` attempts the pane with the variable unset, which is how it
behaves on every default install.

## How the pane is split (no guessed method names)

The method is herdr's own, taken from `herdr api schema` (params `PaneSplitParams`), not
invented:

| Step | RPC (plugin/herdr.js `call`) | CLI equivalent |
|---|---|---|
| split | `pane.split {direction:"right", target_pane_id:$HERDR_PANE_ID, cwd, focus:false}` → `{pane:{pane_id}}` | `herdr pane split --current --direction right --cwd … --no-focus` |
| wait | `pane.read {pane_id, source:"recent", lines:5}` until the shell draws, ~2.5 s at most | readiness is inside `herdr pane run` |
| run | `pane.send_input {pane_id, text, keys:["Enter"]}` | `herdr pane run <pane-id> <command>` |
| check | `pane.process_info {pane_id}` → `foreground_processes[].cmdline` contains the app; `pane.read` for the crash banner | `herdr pane process-info --pane <id>` |

`pane.read` before the command is not decorative: `pane.split` returns as soon as the pane
exists, and text typed before the shell's line discipline is live goes nowhere. After twelve
unsuccessful reads the command is sent anyway — a slow prompt is not a reason to lose it.

The command is the spike's, unchanged, shell-quoted (the entry is the CJS shim):

```
<node> <pixel> <plugin/pixel-app.cjs> -- <page-url>
```

Failure handling: a failed split, or a `pane.send_input` that fails, **closes the new
pane** (`pane.close`) — an empty shell pane beside the queue is worse than no pane — and
the failure goes to the browser fallback with the explanation in the footer. Nothing fails
silently.

Sending the command is not the same as rendering the page, so after the send the launcher
probes, boundedly (7 × 200 ms), for evidence that pixel is the pane's foreground process
(`pane.process_info`), that its own report line appeared, or that it crashed. A crash —
the `pixel crashed` banner, an `ERR_*` line, a missing module — **closes the pane** and
returns the reason, so the footer prints the link plus what went wrong. A pane that is
merely slow is never closed: a crash is concluded only from positive evidence.

## What a person does in the pane, and what is honest about it

Click a field, type, press the page's submit button. The page renders at the ask's own URL
through the scoped token, so the shell's iframe, the sandbox, the null-origin submit
allowance and the wake path are all the ones already tested.

**Verification status, stated plainly.** The herdr half — split a real pane, run a command
in it, have typed text arrive, submit, and the parked agent wake — was measured during the
2026-11-27 spike (`research/tui-render-spike-findings.md`). What has **never** been
exercised end to end is a **mouse click inside a herdr pane**: the spike verified keys
in-pane (`herdr pane send-text` / `send-keys`) and the click only at the X level in ghostty.
That gap remains open. It cannot be closed on this machine in this build: pixel is not
installed (its 282 MB spike install is gone), and from inside a herdr pane the outer
terminal cannot even be identified (§ above). What *is* exercised here is the failure
path: a pane whose pixel degrades to cells is detected from pixel's own line, closed, and
turned into a browser open with the guidance. Treat "click in a herdr pane" as unverified
until someone with pixel installed and a kitty-capable terminal tries it.

A terminal that turns out not to do kitty graphics gets exactly that treatment: the app
prints `degraded renderer "<name>" — this terminal cannot show a page`, the launcher
treats the line as a failed open, closes the pane, and the page opens in the browser. The
half-block render is never left beside the queue.

## Tests

`test/tui-open-page.test.js`:

- `o` on a page ask mints a ticket-scoped link and requests `pane.split` + `pane.send_input`
  with the exact URL (herdr replaced by a real unix socket that speaks its JSON-RPC shape);
- `o` on a non-page ask does nothing — no mint, no split, no footer, no browser;
- pixel absent → the page opens in the browser, with the URL and the optional-install hint,
  and no pane is requested;
- `TERM=xterm-256color`, no kitty markers, no override → the pane **is attempted**, the
  launcher detects that it never loaded (pixel's degraded-renderer line), closes it, opens
  the page in the browser, and the footer names Kitty/Ghostty/WezTerm;
- a 60-column pane → the fallback still fires and the URL is still recoverable from the
  frame once the wrapping whitespace is stripped;
- a browser that cannot start → the URL plus `could not open a browser: <reason> — copy the
  link`, so the footer is still an answer;
- `package.json` declares no runtime dependency **and its bytes are unchanged** (sha256 pin);
- plus unit tests for the resolution order, the shell quoting, the module-entry derivation,
  the `kitty_graphics` scanner (`[terminal]`, the `[experimental]` compatibility key, and
  which wins), the browser-opener order (override, `xdg-open`,
  `open`, `gio open`, no-display, missing binary, spawn failure), and the pane failure paths
  (split refused, no pane id, command refused → pane closed).

The pty tests drive the real TUI in a pty against a throwaway daemon, so the key handling,
the link mint and the footer text are the shipped ones. They never start a real browser:
`UNBLOCK_BROWSER` points at a stub script that records its argv.

**What the pty cannot see.** A pane cannot observe the outer terminal, so
`TERM=xterm-256color` plus the absence of every kitty marker is the closest available
signal for GNOME Terminal, not the terminal itself. The reproduction is exact in the parts
that matter — the decision to attempt, the degraded renderer's own line, the close, the
browser open and the guidance — and approximated in the input (the marker set rather than
the emulator).
