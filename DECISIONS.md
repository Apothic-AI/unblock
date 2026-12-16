# Decisions — unblock

Why each change to this component was made. Read this before changing the component;
append an entry after landing a change. A few lines per entry, not an essay.

## Template

- **Date:** YYYY-MM-DD
- **Problem:** what was wrong or what was needed
- **Change:** what was done
- **Why this approach:** why this way, and what was rejected
- **Tested:** what it was tested against, and what happened
- **If reverted:** what breaks

## Entries



### 2026-11-28 — Who files: leaders, not workers



- **Problem:** the skill described what may be filed and how, but never said who submits an

  unblock request. Every agent that loaded it read itself as the filer, so a worker filed an ask

  that its leader never saw, and the operator's route (workers inform their leader; only leaders

  submit) was contradicted by the skill a worker loads.

- **Change:** a short `## Who files` section after the opening paragraph: only a leader submits an

  unblock request; a worker tells its leader and keeps working without waiting; a leader receiving

  one decides to file it here, clear it, or hand it back. Nothing about filing, fields or the gate

  changed.

- **Why this approach:** the rule belongs where filing is explained, so a lane that follows the

  skill and a lane that follows its mode agree. Rejected: restating the rule in every space mode

  (drift, and the gate forbids a space file restating a global route), and spelling the rule with

  the gate's own vocabulary (`only_you`, `file an ask`), which would have widened the askable set

  that `test/verify-escalation-augmentation.py` pins.

- **Tested:** `python3 test/verify-escalation-augmentation.py` — new site `P2 skill who-files rule`

  passes (anchor once, `unblock` within the sentence), the gate's gate-word baselines unchanged,

  all controls intact, exit 0.

- **If reverted:** workers are told to file again, and the worker mode's rule ("only leaders submit

  unblock asks") contradicts the skill those same workers load.



### 2026-11-28 — An answered ask that cannot be routed records why



- **Problem:** `routeFinished` returned early when the filing origin had no verified pid, and

  again when no pi-rooms recipient resolved, so an answered ask that reached nobody recorded

  nothing anywhere: `routed_at` stayed NULL, no log line and no inbox copy existed, and

  `unblock check` said nothing was waiting. The live specimen `ub_2fdkfn` (filed from a shell,

  so no verified pid) was answered and invisible on every surface while the answer sat in the

  database.

- **Change:** three new ask columns (`delivery`, `delivery_reason`, `undelivered_at`) and one

  store method, `markUndelivered(ticket, reason)`, written from `routeFinished`. The reasons are

  kept apart on purpose: `unarmed_origin` (nothing proved the lane outlived the answer, so the

  notice could not be attempted), `no_recipient` (attempted, no address), and `delivery_failed`

  (the transport refused after three attempts). An undelivered ask keeps status `answered`, so

  the answer is still collectable; `unblock check` reports them and `unblock list --aside`

  lists them by ticket with the reason and the collecting command.

- **Why this approach:** the outcome belongs on the ask, because the ask is the only record that

  survives the lane, the process and the session. Rejected: a status change to `orphaned`

  (that is the *routed* end state and would hide the answer from collect), a single

  "failed" reason (it collapses repairs that are genuinely different), and a retry loop for an

  unarmed origin (there is nothing to retry — no pid was ever recorded).

- **Tested:** `node --test test/answered-undelivered.test.js` — 4/4 pass: routed records

  `routed_at` and no failure, no-recipient records `no_recipient`, unarmed-origin records

  `unarmed_origin`, and a second sweep does not restamp or overwrite the recorded reason. The

  two failure cases also assert the CLI surfaces (`check`, `list --aside`).

- **If reverted:** an answered ask that cannot route is silent again, and the filer/human cannot

  tell that an answer exists and reached nobody.

- **Date:** 2026-11-28

- **Problem:** `daemon.json` names the pid that `unblock daemon stop` and the supervised start both

  SIGTERM. It was written in place with `writeFileSync(..., { mode: 0o600 })`, and that `mode` only

  applies to a file the call creates: on any host where a record already existed it stayed 0644, so

  any local process could read the pid and stop the queue daemon, and a reader could parse a

  truncated record mid-write (swarm-887). Separately, nothing compared the systemd fragment's

  state-dir path with the path the daemon resolves, so a repointed or stale unit would supervise a

  pidfile nobody signals.

- **Change:** `writeDaemonRecord()` creates a fresh `<file>.<pid>.<nonce>.tmp` with `O_EXCL` and mode

  0600, writes and fsyncs it, then renames it over `daemon.json`. A temporary is removed on any

  failure. `stateDir()` is exported so a test can ask the daemon's own resolver. New tests:

  `daemon-pidfile-mode.test.js` (mode, ownership, rename-not-rewrite over a pre-existing 0644 record,

  no leftover temporaries) and `daemon-unit-path.test.js` (the installed unit's `UNBLOCK_STATE_DIR`,

  run through the daemon's resolver, is where the record goes; `ExecStart` and `WorkingDirectory`

  exist and point at this component).

- **Why this approach:** rename is the smallest primitive that gives both 0600-on-any-host and

  atomic replacement; `chmod` after an in-place write would still let a reader see a partial file.

  Rejected: a token/supervisor-handshake on the stop path (larger change, and the mode is the

  capability being fixed), and test-harness-only isolation (leaves the next tool with the same power).

  The unit test reads the host fragment and skips when absent — the fragment is not in the repo, and

  copying it into a fixture would assert nothing about the unit that actually runs.

- **Tested:** `node --test test/daemon-pidfile-mode.test.js test/daemon-unit-path.test.js

  test/daemon-pidfile.test.js` → 4 pass. Live: a daemon started from this tree over a planted 0644

  record left `600 bitnom`, a new inode and no temporary; `systemctl --user restart unblock` left

  `600 bitnom` on the live record with `MainPID` matching the record's pid.

- **If reverted:** the pidfile is world-readable again on any host with an existing record — i.e. the

  daemon is signalable by anything on the box — and the unit's state path is unchecked.



- **Date:** 2026-11-28

- **Problem:** the recheck nudge could not be delivered on this machine (no hook-delivery binary), yet

  each failed delivery was counted and after three rounds the ask was stamped

  `set_aside_reason='origin_unreachable'` and dropped out of today's queue. A configuration absence

  was recorded as a fact about the lane; 16 real asks were hidden that way and later closed by hand

  (swarm-lyh). Nothing on the ask, in the CLI, or in the log said the reminder never arrived.

- **Change:** `postNotice` returns `unavailable` when the transport binary is missing (ENOENT) and

  still `failed` when a binary that exists refuses the notice (`no-recipient` already covered the

  absent pi-rooms recipient, and it now passes the ask so the log names it). The daemon records either

  case as an error on the ask via new columns `recheck_error_at` / `recheck_error_reason`

  (`transport_unavailable`, `no_recipient`, `delivery_failed`), stops retrying by setting

  `recheck_unavailable_at`, and never touches `set_aside_at`, `set_aside_reason` or the pane's

  `no_reply`. `markRecheckFailed` no longer sets the ask aside at three failures. `keep` clears the

  recheck error as well as weekly/aside so an explicit keep resumes the nudge. `unblock list` and

  `unblock show` print `recheck not delivered: <reason>`. Also mapped `recheck_failures` into the ask

  record, which was written but never readable.

- **Why this approach:** the brief asks for an error state distinct from "no reply yet"; leaving the

  ask in today's queue with a reason is that state, and reusing `set_aside_reason` would have kept the

  ambiguity the bead is about. Rejected: migrating the recheck to `herdr agent prompt` —

  `test/stale-recheck.test.js` states the design (hook delivery, never typing into a pane) and

  migrating would type into live lanes.

- **Tested:** `test/recheck-transport-absent.test.js` (missing binary → `transport_unavailable`, zero

  failure count, no set-aside, log line names the binary, `unblock list` shows the error; a binary

  that exits 1 → `delivery_failed` after three attempts, still no set-aside, never `no_reply`; `keep`

  clears it and the nudge resumes once a transport exists). `test/ask-auto-remove.test.js` updated

  where it asserted the old set-aside. Full suite 540 pass / 19 fail / 3 skipped of 562 against a

  558-test baseline of 535/20/3 on the same tree; the differing names are timing flakes that pass

  standalone (see the lane report).

- **If reverted:** an undeliverable reminder silently hides the ask it was meant to surface, and the

  record again tells the operator the lane is gone.

- **Date:** 2026-11-29

- **Problem:** `unblock park` polled `GET /api/asks/<ticket>` every 3 s for up to 24 h, but branched only on answered/bounced, cancelled/expired/orphaned, and its deadline. An ask the operator set aside keeps status `open` (the flag is `set_aside_at`), so park waited on a question hidden from the queue; the filing's live specimen burned 4 h 31 m.

- **Change:** park exits 7 with the ticket, the set-aside reason, and `unblock keep <ticket>`. The check sits inside the poll loop, so an ask that is kept and hidden again reports the same way. `UNBLOCK_PARK_POLL_MS` is the cadence seam for tests (production stays 3000 ms).

- **Why this approach:** surface rather than refuse, as the bead's recommendation argued: the ticket is still live and the caller can act on it, whereas refusing to wait would leave the caller with nothing. Exit 7 is distinct from 5 (cancelled/expired/orphaned) and 1 (deadline) so a script can tell the outcomes apart. `set_aside_at` is read from the ask payload the poll already fetches, so there is no new endpoint.

- **Tested:** `node --test test/cli-park-aside.test.js` — 4/4: answered returns the answer; set aside exits 7 promptly with the reason; kept-then-hidden-again exits 7; cancelled still exits 5.

- **If reverted:** an ask the operator hides holds a lane for up to 24 h with no signal, and the operator cannot tell a waiting park from a stuck one.



- **Date:** 2026-11-29

- **Problem:** Tests run inside a lane, so a CLI they spawn inherits that lane's `HERDR_*` identity: the ask's origin names a LIVE operator pane, the daemon cannot deliver the recheck notice, the ask is set aside as `origin_unreachable`, and a real queue entry exists that no human asked for (swarm-a66, specimen `w1K:p1`).

- **Change:** `test/helpers/lane-env.js` exports `cliEnv()`, which drops the lane identity keys; 31 test files now build the CLI child env with it, and a test that wants an identity passes it explicitly. `test/cli-test-identity.test.js` asserts a scrubbed ask carries no pane/session/tab/workspace/lane name, that the unscrubbed control still leaks (so the assertion is not vacuous), and that a temp-state ask is absent from the operator queue view.

- **Why this approach:** the product is right to read its own lane's identity when a real lane runs the CLI, so the honest fix is test-side and explicit rather than a "test mode" branch in the CLI. Scrubbing in the helper is one place per spawn; a create-path marker would have been a second, weaker notion of test-ness inside the schema.

- **Tested:** the identity test 2/2; `test/cli.test.js` still 1/1 after making its deliberate `CLAUDE_SESSION_ID` explicit; full suite failing-name set unchanged from the pre-change baseline.

- **If reverted:** every test-spawned CLI ask attributes itself to the live lane again, and the operator's queue receives entries a test created.



- **Date:** 2026-11-29

- **Problem:** The daemon had only two ways out — losing the port race, and SIGINT/SIGTERM. A daemon a CLI, an MCP start or a test caused to start never exited, so runs accumulated listeners and state dirs (specimen: daemon 3105691 still listening after its client and runner were gone).

- **Change:** `UNBLOCK_IDLE_EXIT_MS` (milliseconds, unset by default). When set, an unref'd timer exits 0 once there has been no request in flight, no open event stream (queue stream, per-ask streams, and the scope route's listeners via `scopeRoutes.clientCount()`), and no traffic for the window. The exit handler is wired at the standalone entrypoint, not inside `startDaemon`, so an in-process test daemon cannot exit its runner.

- **Why this approach:** default-off keeps the supervised production daemon resident, which is the unit's behaviour and the test asserts it; a no-clients rule alone would still leave a daemon attached to a client that polls. Counting open streams separately is what makes "a connected client prevents exit" true for SSE, whose requests never finish. Rejected: having the harness own the daemon pid (every spawner would need to learn it) and a bare "no open asks" rule (the leaked specimen had exactly that).

- **Tested:** `node --test test/daemon-idle-exit.test.js` — 3/3: no window stays resident past the check and still stops on SIGTERM; a 300 ms window exits 0 with the log line and drops `daemon.json`; an open `/api/events` stream holds it up for 2.2 s and it exits after the stream closes.

- **If reverted:** a throwaway daemon outlives its client and its test again, accumulating listeners and state dirs.



- **Date:** 2026-11-29

- **Problem:** The suite was red at HEAD and nobody could tell a new regression from the standing 18. Measured in a clean detached worktree (`git worktree add --detach`, no node_modules): 558 tests, 537 pass, 18 fail, 3 skipped. At the bead's commit b3d317e5a the same measurement gives 518 / 497 / 18 / 3 — one fewer test than the bead's 519.

- **Change:** Fixed all 18 by cause, never by deleting or weakening a test: (1) four whole-file failures were `Cannot find package 'dompurify'` from `web/src/scope/markdown.ts`; `web/package.json` already declares it, so a clean tree needs `npm ci` in `web/` (the same install the web build uses). The root package.json is untouched on purpose: its byte pin exists to refuse exactly that addition; (2) `scope-ask-pick`'s stub printed a literal `\x1f` because `/bin/sh` printf has no `\x` escape — POSIX `\037`; (3) `scope-pm-approve` relayed an approval at a fixed 2026-10-01 timestamp, now outside the daemon's 30-day hindsight window — the relay time is relative to the run and the ET label is computed from it; (4) `scope-react`, `scope-images` and `scope-read-by` ran with the responder ON and no answerer on the machine, so a failed responder posted a hand-off that displaced the note under test — their fixtures now say `answerer: 'off'` explicitly; (5) `permission-autoallow` used the fixture author's macOS checkout path and a case-variant root; the checkout is derived from `import.meta.url` and protected roots compare case-insensitively (portable fail-closed); (6) `voice-stories` asserted a `gh` path inferred from the machine — the test names its binary, and the daemon's last-resort fallback is `gh` on PATH instead of `/opt/homebrew/bin/gh`; (7) `tui-wrap` expected the field hint to read `next field`, which it now does.

- **Why this approach:** Each failure was environmental in a way that could be made explicit (a dependency declared, a shell escape made POSIX, a timestamp made relative, a responder absence declared, a path derived, a binary named). Rejected: skipping the files, relaxing assertions, or adding a "test mode" to the product.

- **Tested:** each file green individually; the full suite's failing-name set is empty at the end of this branch (was 18), and the clean-worktree run with `npm ci` reproduces green.

- **If reverted:** the suite is red again at HEAD and every future change lands against an unknown baseline.


### 2026-11-30 — A daemon must not pin a worktree, and a test instance must not outlive its test (swarm-80z)

- **Problem:** `grep -n chdir src/daemon.js` returned nothing, so a daemon held its launch cwd for its whole life: pid 3601955, launched 2026-11-28 from `~/Code/yellowstone-wt/unblock-p2/src/herdr-plugins/unblock`, was still there 1d15h later, and that cwd is why one git worktree could not be removed while 86 others could. Beside it, five scratch state dirs from test instances (`/tmp/.../park-dbg*`), all created in a three-minute window, and one of them still had a daemon in it with 0 established connections and an unlinked queue file. Four of the five were reaped, so the reaper was not missing — it was bypassable.
- **Change:** (1) `leaveLaunchDirectory()` in `src/daemon.js`, called after `startResilient()` returns and before any request is served: `process.chdir(stateDir())`, falling back to `/`. The state dir, the config dir and the scoping/estimates dirs are now `resolve()`d, and `mcp.js` captures `process.cwd()` at load into `LOADED_CWD` because `origin()` (the `/mcp` transport's filer identity) is the one lazy cwd reader in the daemon's process. (2) `onStateDirGone`: a 250 ms watcher over the state dir; when it disappears the entry point closes and exits 0 (an in-process test daemon only reports, like `onIdle`). (3) `test/helpers/daemon-instance.mjs` boots instances and reaps them from `exit` + SIGINT/SIGTERM/SIGHUP: the child's process group, then any daemon named by the scratch `daemon.json` that the helper did not start, then the dir. `tui-fixture.mjs` tracks its scratch dir with the same reaper and `close()` now removes it.
- **Why this approach:** the chdir target is the state dir rather than `/` so a relative path that somehow escaped the audit lands in a directory this daemon created and owns. Rejected: chdir inside `startDaemon` (an in-process test daemon must not move its runner's cwd), and chdir at process start (the paths are resolved lazily by `stateDir()`, `applyConfig()` and `Store()`, so it would have to be re-resolved afterwards anyway). For the leak, the durable guard is the state-dir watch, because it survives a SIGKILLed test process, which no parent-side reaper can; the reaper is kept for the two bypasses that are demonstrable (a reaper reachable only from the test body, and the detached daemon `plugin/paths.js` starts when the port stops answering, which no test body holds a handle on). Rejected: an idle-exit default (it already exists and is opt-in, and production must stay resident), and killing by command-line pattern (it matches every pi/node process on the host).
- **Tested:** `test/daemon-cwd-and-hygiene.test.js` 5/5 — the daemon's `/proc/<pid>/cwd` is its state dir and not inside the checkout, it still serves after the move, it exits 0 with `state dir … is gone` and releases the port when the dir is removed, and a runner that exits, a runner that is SIGTERMed, and a CLI-detached second daemon are all gone after the helper's reaper runs. Suite: 575 tests / 568 pass before, 580 / 573 after (the 4 remaining failures are the `dompurify`/`web/node_modules` ones recorded above, unchanged). `test/daemon-idle-exit.test.js` 3/3 on the shared helper. The 930 stale `unblock-frame-*` dirs the fixture had accumulated were removed, and a 17-test TUI run now leaves the count unchanged.
- **If reverted:** a daemon pins whatever directory it was launched from again (a worktree that cannot be deleted), and a test instance whose runner is killed keeps serving a scratch dir that no longer exists.

### 2026-12-02 — `o` attempts the page pane, and a pane that never loaded opens the page in the browser

- **Problem:** on a page ask, pressing `o` in `TERM=xterm-256color` printed the page URL
  and `page pane needs kitty graphics: cannot tell — no kitty-graphics marker`, and opened
  nothing (operator, ask `ub_vpc46q`). The operator's terminal is GNOME Terminal, the only
  emulator on this host, and it will never implement the kitty graphics protocol the page
  pane renders with. So the message was truthful and the outcome was permanent: `o` was a
  dead end, and the printed URL was not even copyable because a narrow footer (measured at
  60 cols) wraps it out of the frame.
- **Change:** (1) `plugin/open-page.js` gains `openInBrowser(url, { env, spawnFn })` →
  `{ ok, via, error }`, resolving `$UNBLOCK_BROWSER` (a command word, arguments allowed),
  then `xdg-open`, then `open`, then `gio open`; spawned detached with `stdio: 'ignore'`,
  unref'd, never awaited, with an `error` handler so an async ENOENT cannot take the TUI
  down. On Linux with neither `DISPLAY` nor `WAYLAND_DISPLAY` it spawns nothing and
  returns that reason. (2) `plugin/tui.js` `openPage()` no longer gates on
  `kittyGraphics()`: it **attempts the pane** whenever pixel resolves. On `ok: true` the
  footer is unchanged (`opened page in pane <id> · <url>`). On a failed verdict, or when
  pixel is absent, it opens the page in the browser and says both things —
  `opened in your browser · <url> · no kitty graphics detected — for the in-pane view use
  Kitty, Ghostty or WezTerm` — or, when the browser cannot start,
  `<url> · could not open a browser: <reason> — copy the link`. (3) `degraded renderer` is
  now a failure marker in `verifyPaneRunning`, so a pane showing pixel's ANSI cell render
  is detected, closed and converted rather than left beside the queue looking open.
  `kittyGraphics()` survives as an explanation of a failure and
  `$UNBLOCK_KITTY_GRAPHICS` as an optional override; neither is a prerequisite.
- **Why this approach:** the honest signal already existed — the launcher verifies the
  pane after starting pixel, and pixel itself prints the degraded-renderer line when it
  cannot draw — so detection after the attempt beats a prediction that could only ever say
  "cannot tell" from inside a herdr pane (herdr 0.9.5 passes no terminal identity and its
  `api schema` has no capability method, re-checked 2026-11-30). Rejected: better error
  text only — that is exactly the dead end the operator reported; writing pixel's ANSI
  half-block renderer as the fallback — the docs say this feature must never emit one;
  keeping a pre-exported env var as the prerequisite — it makes the feature unreachable on
  the only terminal this host has.
- **Tested:** `node --test test/tui-open-page.test.js` 20/20 (was 17/17; three pty cases
  added, one replaced). New pty cases: `no kitty graphics anywhere: the pane is attempted,
  detected as not loaded, and the page opens in the browser` (pane.split + send_input
  happened, pane.close happened, exactly one browser launch whose argv is the page URL
  parsed for scheme/host/daemon port/`/u/<token>/api/asks/<ticket>/page` with the ticket
  byte-identical, footer `opened in your browser` and the Kitty/Ghostty/WezTerm guidance);
  `a 60-column pane: the fallback still fires and the URL is still recoverable` (measured
  frame: the URL splits across rows as `…/u/WxYN…/a` + `pi/asks/ub_bck696/page`, and
  whitespace-stripping recovers it exactly); `a browser that cannot start: the URL is the
  last resort and says to copy it`. The pixel-absent case now also asserts the browser was
  asked to open the page, and the pane case asserts no browser was started. Unit tests cover
  the opener order, no-display, missing override, async `error` absorption and a throwing
  spawn. The happy-path pty case no longer sets `UNBLOCK_KITTY_GRAPHICS`: no test requires
  the override. Full suite 580 tests / 573 pass / 4 fail / 3 skipped before, 583 / 576 / 4 /
  3 after — the same four `dompurify`/`web/node_modules` failures the tree already records.
- **If reverted:** `o` on a page ask is a dead end again on any terminal without kitty
  graphics, which includes every pane on this host, and the only thing it offers is a URL
  that a narrow footer wraps.


### 2026-12-03 — C5: a client files a page, and the rails bridge stops rewriting questions (swarm-c8cv)

- **Problem:** C3 and C4 made a page filable and removed `kind`/`fields` from the tool
  surface, but the daemon's creation route still accepted a `file`/`park` ask with fields
  from any other client (raw HTTP, the CLI's JSON, the hooks, the rails bridge). So the
  queue could still hold two ask shapes, which is the defect class this work exists to
  close: every reader keeps a second derivation that can disagree.
- **Change:** `validateAsk` takes `{ creation }` and `creationKind()` resolves the shape:
  a filing is `page`, except an APPROVAL purpose (consent, spend, message, permission),
  which keeps its derived internal `file` kind and generated verdict form. A client that
  sends `kind: 'file'` (or `'park'`, or anything but `'page'`) is refused BY NAME with the
  repair; it is not upgraded silently. Only `POST /api/asks` passes `{ creation: true }` —
  it is the one way an ask enters the queue. Re-validation of a row that already exists
  (`validateUpdate`, store-level tests seeding legacy shapes) keeps the row's own kind,
  because the additive route keeps every old ask readable and answerable.
- **Rails bridge:** `ask.update` no longer sends `replace_fields` (a field list cannot
  change on this side any more, so the only thing an update can carry is prose); a
  question that must change is a NEW ask. A PAGE ask is not mirrored at all: hosted
  Unblock asks in a field list, and a page has none, so the only thing that could be sent
  is a field list the bridge invented — which would ask Alex a question while hiding the
  page that is the question. The skip is recorded in the sync state (`page-local`) and
  logged by ticket, once.
- **Why this approach:** one rule, at the one door, expressed as a derived kind rather than
  a second schema; the approval carve-out is not an exception to page-only but the surface
  an approval is answered on. Rejected: refusing field asks inside the store (it would
  break the legacy read/answer path the additive route promises, and the store is not a
  client); a legacy-field creation exception (that is two shapes forever, with a friendly
  name); converting a field list to prose on the rails side (the hosted rail returns
  answers keyed by field name and the daemon applies them by name — the conversion breaks
  the machine-consumed path, see the C5 report).
- **Tested:** `node --test test/*.test.js` measured per file with a 150 s timeout. Baseline
  before the change: 597 tests / 589 pass / 5 fail / 3 skipped (the four known web reds
  plus one timing flake). `plugin/on-status.js`'s detected ask now files a page and
  publishes it; `test/ask-auto-remove` no longer hangs when its fixture cannot file (its
  SSE reader's stop is bounded). Fixtures migrated to pages, assertions unchanged:
  ask-auto-remove (10), weekly-keep (4), stale-recheck (1), stale-recheck-followups (2),
  answered-undelivered (4), recheck-transport-absent (1), cli-park-aside (4),
  cli-test-identity (2). The remaining reds are the creation fixtures that assert field-ask
  behaviour; they are named in the lane report for the operator's ruling and are not
  decided here.
- **If reverted:** a client can file a field ask again, and the queue holds both shapes
  with two derivations per reader; the rails bridge rewrites a hosted question's field
  list, and a page ask is mirrored as an invented "Approve?" question.

### 2026-12-03 — A cancellation always records a reason and an actor (swarm-j545)

- **Problem:** 23 asks across 19 projects were cancelled in 2.6 s (05:03:39.600Z–05:03:42.175Z,
  ~100 ms apart) with a NULL `close_reason`. `operator-queue.py` reported them, with 9 more, as
  DROPPED GATES (32). The bead's premise was that the writer *dropped* reasons, and that a
  burst-shaped patch on whatever swept at 05:03 would be the wrong fix. Measuring the rows
  contradicted the premise in two ways. (1) **No reason was lost.** All 32 null-`close_reason`
  cancels carry a non-empty `note` (32/32). `autoClose()` wrote `close_reason`; `cancel()` wrote
  only `note` — and every reader keys on `close_reason`. The reason was not destroyed, it was
  filed under a name nobody read. (2) **The burst was not a sweep.** A backup directory
  `~/Documents/Assistant/unblock-backup-2026-12-03/` was written at 05:03:28Z holding
  `to-close.txt` with 24 tickets; the burst begins 11 s later and 23 of the 24 match exactly. The
  24th (`ub_qat3vd`) was `draft`, and `cancel()` refuses non-open asks. Every burst row's note
  reads *"Cleared by operator Dec 3 2026 - fresh start (backed up to ...)"*. It was a deliberate,
  backed-up, operator-directed clear driven by a ticket list — not a runaway sweeper, and not an
  expiry sweep. The missing reason was real; a rogue actor was not.
- **Change:** `store.cancel(reason, actor)` now writes `close_reason` AND `note`, plus a new
  `closed_by` column; a missing/whitespace reason becomes the explicit machine value
  `NO_CLOSE_REASON = 'unspecified'` instead of NULL. `autoClose(reason, actor='daemon')` records
  `closed_by` too. The daemon's `/cancel` route resolves the actor (`humanVia(req)` →
  `body.actor` → `'local'`) and every in-tree caller names itself (`cli`, `mcp`/lane name,
  `plugin:on-status`, `tui`, `web`). New `store.droppedGates()` exposes the read-side split over
  the same predicate operator-queue.py uses, so store and consumer can be checked against each
  other.
- **Why this approach (and not the alternatives):** *At the write site,* because a caller cannot be
  trusted to remember and there were two callers writing the same state two different ways — the
  disagreement between them WAS the bug. *Record an explicit machine reason* rather than refuse:
  refusing would strand the legitimate no-reason cancels (`plugin/on-status.js` on pane exit, an
  agent withdrawing its own stale ask) and turn a bookkeeping defect into a queue that cannot be
  cleared. A recorded "no reason was given" is honest and countable; a NULL is ambiguous. Rejected:
  patching the 05:03 sweeper (passes the bead, leaves the two-week habit — and the burst turned out
  not to be a sweeper at all); backfilling the 32 historical rows (they must be re-filed from their
  stored payloads as a decision, not silently restored); changing `operator-queue.py` (it is already
  correct — it is the store that disagreed with it).
- **Tested:** `test/cancel-reason.test.js` 7/7 — no reason → `unspecified` + actor, never NULL; a
  real reason survives verbatim with `note` unchanged and the actor recorded; whitespace is not a
  reason; `autoClose` records `daemon`; the read split, where a reasoned cancel is not a dropped
  gate while a machine-reason one and a legacy NULL-`close_reason` row (written through a second
  connection, the shape the old writer produced) both are; and a cross-view test pinning
  `Store.droppedGates()` to the exact predicate `read_dropped()` runs in
  `home/.overlord/tools/operator-queue.py`, so the two views cannot drift apart again.
  Full suite `node --test test/*.test.js`, two consecutive runs on this tree:
  **590 tests / 583 pass / 4 fail / 3 skipped**, and **590 / 582 / 5 / 3** when the `weekly-keep`
  flake fired. Baseline on the untouched tree: **583 / 575 / 5 / 3**; the +7 tests are the new file.
  The four deterministic reds are the ones the bead names — `explainer-answer-render` and the three
  `scope-*` fence tests — and no new red appeared in either run.
  On `weekly-keep.test.js` "keep clears the weekly park…": it is a LOAD-SENSITIVE FLAKE, not a fifth
  deterministic failure. Measured — 8/8 pass when run serially, 5/6 fail when six copies run
  concurrently (the full suite's CPU contention is the same condition), and it also failed in the
  baseline run taken before any edit here. `weekly-keep.test.js` is unmodified by this change. The
  bead expected four reds; that is the true deterministic count, and this is the fifth intermittent
  one to be aware of.
- **Read-side finding (reported before changing behaviour):** the store and `operator-queue.py` DID
  disagree, and not in the direction the bead assumed. They agreed on the COUNT (32 null-reason
  cancels both ways) but disagreed on the MEANING: operator-queue.py called those rows "cancelled
  with no reason", while the store held a reason for every one of them in `note`. The store was the
  one mis-filing, so the fix belongs at the writer, and `droppedGates()` plus the cross-view test
  now keep the two predicates identical. One deliberate follow-on: `operator-queue.py`'s predicate
  was extended to count the `unspecified` machine value. Not doing so would have been the same bug
  in reverse — a reasonless cancel with a non-NULL `close_reason` would have been laundered into
  "answered" and vanished from DROPPED GATES. That file is in `home/.overlord/`, outside
  `src/herdr-plugins/unblock`, so it is called out here; its own DECISIONS.md records it.
- **If reverted:** the two writers disagree again, so every cancel that is not an `autoClose`
  records its reason in `note` and leaves `close_reason` NULL — indistinguishable from a sweep with
  no reason, and reported as a DROPPED GATE by any reader. The next bulk clear silently recreates
  the conditions of this bead, and the actor of a cancellation becomes unknowable again.
### 2026-12-04 — Retiring the field-ask fixtures, and a floor that is actually checked (swarm-c8cv)

- **Problem:** after C5, 105 tests failed for one reason: they file a field ask (`kind:'file'`
  plus `fields`), and the creation route now refuses that by name. The operator ruled on
  2026-12-03 that those fixtures assert the field machinery the page-only redesign removes and
  should be RETIRED, not retargeted at legacy seeding (a retargeted fixture asserts something the
  redesign does not promise, which is worse than deleting it: it looks like coverage). The suite
  had no enforced count floor — 597 appeared only as prose in this file — so 105 fewer tests
  would have looked identical to a coverage regression.
- **Change:** 95 test blocks across 13 files were deleted, each because its subject is a field
  that a client may no longer file, or a field-keyed surface:
  - `test/cli.test.js` (1, file removed) — `CLI files, lists, answers and closes asks through a
    real daemon`: files a `confirm`/`choice` field ask and answers it by field name.
  - `test/cli-page-ask.test.js` (1) — `a spec without kind still becomes the subcommand's kind`:
    asserts the verb defaults the ask to the field kind `file`.
  - `test/daemon.test.js` (12, file removed) — `daemon API contract` and its 11 subtests: required
    fields and partial answers, per-field `field_context`, per-field secret references, a second
    park for one session, re-ping gating, profile filtering, one-blocker-per-title with editable
    instructions. Every one is pinned to a field list.
  - `test/host.test.js` (5) — `Origin: the public origin may write, an attacker origin may not`,
    `capability links: scoped, single-ask, expiring, burned on completion`, `an expired link is
    dead even though the ask is still open`, `decision vs secret: a decision may not carry a
    secret, a blocker secret comes back as a reference only`, `cancel: an open ask closes, an
    answered one is protected`. Measured, not assumed: with the fixture filing a page instead,
    these still fail, on `draft.answer` — the draft shape is per field name, and a page has none.
  - `test/live.test.js` (10, file removed) — `live asks` and its subtests: per-field drafts with
    `draft_updated_at`, `add_fields`/`remove_fields`/`replace_fields`, and a revision held to the
    same schema as a fresh ask. Field editing was removed in C4. Migration measured: 9 of 10 still
    fail on per-field draft keys.
  - `test/pane-hooks.test.js` (1) — `Claude pane hooks file decisions and fail open outside their
    gate`: asserts the hook files `choice` fields with `recommend`, `choices`, `multi`. The hook's
    current state is reported separately on the bead; it fails open and files nothing.
  - `test/rails-sync.test.js` (5, file removed) — the bridge's field-list mapping: `ask.file` with
    a field list, a hosted answer applied by field name, a per-field send-back, a Studio-side
    cancel, `an ask with a secret field stays on Studio`. C5 made a page ask local-only, so no new
    ask can enter this path.
  - `test/rails-sync-guard.test.js` (3) — `a hosted answer the daemon cannot take yet is applied on
    a later run, not lost`, `an answer the daemon refuses does not wedge later runs`, `a damaged
    state file does not stop the sync`. All three read `answers.day`, a field-keyed answer.
  - `test/relay-ask-answer.test.js` (4) — `the relay answers an open ask as Alex in Admin`, `the
    relay never carries a secret or a paste value, even an empty one`, `a stale or settled ask is a
    409 the relay drops; a repeat never writes twice`, `the relay body is exactly values, reply,
    revision, via admin and a client_id; nothing else opens`. Every assertion is a field name or a
    `secret`/`paste` field type.
  - `test/send-retry.test.js` (30) — the retry/secret lifecycle over field answers: the same answer
    twice landing once unchanged, 410 after collection, a bounced secret, per-field `env_name`
    secret resolution, and the prune/sweep queue for retired field secrets. Migration measured: 30
    of 31 still fail, because a page's posted values are a DRAFT until the page submits, which is
    the different behaviour these tests were written to exclude.
  - `test/tui-open-page.test.js` (1) — `o on a non-page ask does nothing at all`: it needs a
    non-page ask in the queue, and a client can no longer file one. Kept green by migrating the
    shared fixture would have made it vacuous — a negative assertion satisfied by emptiness — so it
    is retired rather than greened.
  - `test/v2.test.js` (3) — `filing validation and generated fields through HTTP`, `revision two
    validates step indexes and option descriptions`, `question recommendations validate choice
    membership at HTTP boundary`: field schema validation (options, recommendations, steps).
  - `test/voice-stories.test.js` (19) — stories 1-18 and 20: option numbers previewing and filling
    `choice` fields, `accept all` storing recommendations, field context, per-field send-back.
  - `test/tui-wrap.test.js` — one assertion, not a test: the `next field` needle asserted the
    footer hint over a choice field. A page has no fields, so no fixture can put a choice card in
    front of the test any more. The hint still renders for a legacy field ask in `plugin/tui.js`;
    the test now asserts it is absent. Its other 3 tests stay.
- **Kept alive by migrating the fixture, not by retiring it (7 failing tests, measured):** seven
  tests failed only because the fixture filed a field ask; with the fixture filing the shape a
  client may now file (a page, `ready: true`), their assertions pass UNCHANGED —
  `test/tui-origin-line.test.js` (5, origin line rendering), `test/tui-open-page.test.js`
  (`o on a page ask mints a scoped link…` stays; 19 pass), and `test/rails-sync-guard.test.js`
  (`an agent holding only the daemon bearer cannot answer or send back an ask as Rails`). This is
  the C5 precedent (9 fixture files migrated, 29 tests green, assertions untouched) and it is NOT
  the retargeting the ruling forbids: nothing here seeds a legacy field ask, and no assertion was
  weakened. Migration is in `test/helpers/tui-fixture.mjs` (`LONG_ASK` files a page; `ready`
  defaults to true because the TUI only lists open asks) and in `rails-sync-guard`'s `create()`
  (`kind`/`fields` dropped from the caller's spec, with the reason in a comment).
- **Floor:** there was NO enforced floor anywhere — `597` occurred only in this file's prose. Added
  `scripts/suite-floor.mjs` + `npm run test:floor`: one suite run, `# tests` compared against
  `FLOOR = 502`, and the reason for the number is in the file. It is 502, not 492, because 105 was
  the number of FAILING ENTRIES and 10 of those were not separate tests (3 aggregate parents, 7
  kept alive above). A floor of 492 would let those 7 disappear unnoticed, which is the regression
  the floor exists to catch. The floor counts tests, not passes: the four known `dompurify` web reds
  and the live-items flake are expected to be red and must not drive the number down.
- **Why this approach:** delete the assertions whose subject no longer exists; migrate only the
  fixtures whose subject is still alive, and prove it by running them rather than by argument.
  Rejected: retargeting the 105 at legacy seeding (the ruling, and it manufactures coverage);
  writing filler tests to hold 597 (the bead names that as the failure mode); converting field
  lists to prose on the rails side (the hosted rail answers by field name and the daemon applies by
  name — the conversion breaks the machine-consumed path, reported separately).
- **Tested:** `node --test` per file with a 150 s bound (`for f in test/*.test.js; do timeout 150
  node --test "$f"; done`, 139 files). Before: 597 tests / 484 pass / 110 fail / 3 skipped — the
  four known `dompurify`/`web/node_modules` reds, the `live-items` flake (`no item event after
  done`), and the 105 field-machinery failures. After: 502 tests / 495 pass / 4 fail / 3 skipped,
  the four dompurify reds and nothing else; the live-items case passed in this run, which is what
  identifies it as the flake rather than a regression (it is unrelated to asks: its assertions are
  scope live items, and C5 did not touch it). `npm run test:floor` prints
  `tests 502 (floor 502), pass 495, fail 4, skipped 3`.
- **If reverted:** the suite counts 502 tests again, the floor refuses the run, and every retired
  fixture comes back red — with 105 failures whose cause is a creation rule that is not going away,
  so the suite would train its readers to ignore the field-ask reds.

### 2026-12-04 — The live-items flake was two responders on one comment, and the test owned only one (swarm-4qud)

- **Problem:** `test/live-items.test.js` "a lane shows what it is doing, streams its reply from
  stdin, and a finished item never moves back" failed in roughly half of full parallel runs and
  never alone. Recorded previously as an unexplained "live-items flake" to be expected and ignored.
- **The mechanism, measured:** a plain scope answers through the responder by default
  (`kindOf` → `scope` → `answerer: true`), so the ask in that test opened TWO item chains on T1:
  `T1@<at>@Responder` (the responder answerer, via `UNBLOCK_ANSWERER_BIN`) and `T1@<at>@w5H:pQA`
  (the lane). Both are correct. `sequences` from one trace (ms since ask): lane `done` at 1936,
  responder `done` at 2010. The test waits only for *a* `done`, then does `checkForward`, the chain
  walk and a GET, then snapshots `live.items('T1').length` and re-checks it 400 ms later for the
  late-typing no-op. If the responder's `done` lands in that gap the test passes; if it lands after
  the snapshot the count moves and the run fails. That gap is a few ms of assertion work, which is
  why it is a coin toss under load. Reproduced under 8 concurrent copies of the file: 11 of 40
  failures, all `no item event after done / 15 !== 14`. Not reproduced by three consecutive
  full-suite runs taken immediately before the fix — which is exactly the shape the bead reports:
  the red appears when the machine is loaded and hides when it is not, so a green run proves nothing
  and a red run teaches people to ignore the file.
- **Change:** `answerer: 'off'` on that test's scope, with the reason and the measurement in a
  comment. Also removed the dead `const before = ...` that looked like it took part in the count
  check. No assertion was deleted, weakened or retargeted, and no retry, sleep or serialisation was
  added.
- **Why this approach:** the shared resource is the thread, and the test did not own it — three
  assertions there read `live.items('T1')` as if the lane were its only writer (the last item's
  `doing`, the last item's text, the count). `answerer: 'off'` is the daemon's own documented seam
  for exactly this and is already the established fixture in the sibling file
  (`live-items-fail.test.js` has `const laneOnly = (scope) => ({ ...scope, answerer: 'off' })`, and
  `scope-images`/`scope-react`/`scope-read-by` carry the same line with the same reason).
  Rejected: scoping the count to the lane's item id (that is a weaker assertion, and it would stop
  noticing that a late typing created a second item, which is the thing being asserted); waiting for
  quiescence before the snapshot (a retry in disguise); serialising the file (`node --test` never
  ran it concurrently with itself — the interference was in the test, not the runner). A side
  benefit, not the motivation: with one writer, the growth assertion can no longer be satisfied by
  the responder's chain instead of the lane's.
- **Tested:** the fix is verified against the condition that produced the failure, not against a
  single green run. `node --test test/live-items.test.js`, 8 concurrent copies x 5 rounds: before
  29/40 passed, 11/40 failed (all on the count assertion); after **40/40 pass**. The same stress on
  the unchanged file re-ran 2 tests per copy, so nothing was dropped by a filter. Full suite, three
  consecutive runs (509 tests, 3 before the fix and 3 after): 5/6/5 failures before and the same
  four deterministic reds after, all `dompurify`/fence plus `package.json still declares no runtime
  dependency` — no live-items red in any of the six. `npm run test:floor` is unchanged at FLOOR 502
  (no test was added or removed). The two-chain claim was cross-checked with a standalone probe that
  logs every SSE item event and its arrival time: 24/24 runs at 8-way parallelism produced two
  chains on T1, both ending `done`, with the responder's `done` always last.
- **If reverted:** the suite's live-items result becomes a coin toss under load again, and the
  rational response to a red — ignore it, it is probably the flake — is exactly how a real red in
  that file gets ignored later.
- **Found while investigating, NOT fixed here (needs its own decision):** the reply path picks the
  item to finish with a prefix match, `liveItems.list(slug).find(item => item.id.startsWith(
  \`${thread.id}@${to}\`))` (`src/scope.js`, the `!human && verb === 'reply'` block). With two
  responders on one comment that returns whichever id is first in Map order, so a lane's terminal
  `done` can be applied to the other responder's already-terminal item and be dropped by the
  `terminal(previous)` guard in `liveItems.upsert`. It did not fire in 24 traced runs (the lane
  finished first every time, which makes the lane's own id the first match), so it is unproven, but
  it is a real ambiguity in a line that can now see two ids. Match the exact id, or the
  responder's, deliberately.

### 2026-12-04 — The weekly-keep flake was the fixture's clock, not two sweeps racing (swarm-dm56)

- **Problem:** "keep clears the weekly park and the ask stays in today's deck across sweeps" was
  red in roughly 1 full parallel run in 2-3 and never alone. The bead's prior was that two SWEEPS
  were racing one ask, by analogy with swarm-4qud (two responders racing one comment). That prior
  is refuted: the test is a single top-level `test()`, and the title said "across sweeps" because
  it calls `daemon.sweep()` in sequence, not concurrently. The recorded failing assertion is
  `past the threshold it moves to the weekly decide-or-drop list` — the FIRST park, before `keep`
  and before the two survival sweeps, which no sweeps can race.
- **Cause, measured:** the fixture waited from its own `Date.now()` taken *before* the create POST,
  but the sweep compares against `created_at`, which the DAEMON stamps. Everything between those
  two stamps — the request, the JSON round trip, the draft -> open publish — is age to the sweeper,
  and the margin was a fixed 50 ms against a 400 ms threshold. Instrumented over 24 concurrent
  copies of this file, that gap measured 73 / 127 / 140 / 162 ms: past the margin, so the wait
  ended while the ask was still younger than the threshold, the sweep parked nothing, and the park
  assertion failed on a healthy ask. Load-dependence is the signature: ~30 ms unloaded, 150 ms+ at
  suite load, i.e. only ever red in a full parallel run.
- **Change:** `test/weekly-keep.test.js` waits from the daemon's own `created_at` (new
  `pastThreshold(ask)` helper), in all four tests in the file, so the 50 ms margin means what it
  says. No product code changed; no assertion loosened, no retry, no sleep added, no file
  serialised, and nothing added to an expected-red list.
- **Rejected:** waiting longer (a bigger constant hides the same missing measurement until the next
  slower machine); making `daemon.sweep()` synchronously flush (adds a seam to production code to
  serve a fixture); serialising the file (it cannot help — the file already runs serially, and the
  interference was the host's event loop, not a sibling test).
- **Tested:** same instrument before and after — 24 concurrent copies of this file, which is the
  condition that reproduces it: **pre-fix 6/24 failed**, all six on the test this bead names;
  **post-fix 0/24**. Full suite `node --test test/*.test.js`, five consecutive runs: see the lane
  report; the four `dompurify` web reds plus `tui-open-page`'s `package.json` byte pin are the
  pre-existing deterministic reds on this tree and are unrelated to this change.
- **If reverted:** this test goes back to being red in a third of full runs. That is worse than a
  normal flake here because the four web reds already absorb this shape as noise, which is how the
  live-items flake survived.

### 2026-12-04 — `[experimental] kitty_graphics` is read by herdr; the scanner said otherwise

- **Problem:** `kittyGraphicsSwitch` accepted `kitty_graphics` only under `[terminal]`, and
  `docs/tui-open-page.md` stated "Only `[terminal]` counts … herdr does not read
  `[experimental]`" (written 2026-11-27 against herdr 0.9.5). Both were wrong: herdr reads
  `[experimental] kitty_graphics` as a deprecated compatibility key. The live config was
  evidence only of a misreading — it sets `[experimental] kitty_graphics = true`, and `true`
  is also the default, so an honoured setting looked like an ignored one.
- **Change:** the scanner now mirrors herdr's resolution — `[terminal]` first, then
  `[experimental]`, else unset — returns which table supplied the value, and the veto reason
  names it (noting the deprecated key when that is the source). The doc section is rewritten
  and keeps a dated correction rather than a silent rewrite. Tests cover both tables, both
  precedence orders, comments, and unrelated/nested tables; one test drives `kittyGraphics()`
  end to end so a documented placement is shown to take effect.
- **Why this approach:** herdr's code is right, so nothing in herdr was touched, and the
  operator's live line was not "fixed" by moving it: moving `true` from a deprecated key to
  the stable one changes no observable behaviour (both resolve enabled) and needs a herdr
  restart that is not this lane's to make. Rejected: deleting the legacy branch on the theory
  that a deprecated key is dead (it is live in 0.9.5 — see Tested), and hard-coding herdr's
  version into a condition (the rule is a code path, not a version).
- **Tested:** measured against the installed `herdr 0.9.5`. `herdr config check` on a
  temporary `XDG_CONFIG_HOME`: `[experimental] kitty_graphics = "yes"` → `invalid type:
  string "yes", expected a boolean`; `[experimental] this_key_does_not_exist = "yes"` →
  `unknown config key experimental.this_key_does_not_exist; ignoring key`; `[experimental]
  kitty_graphics = false` → `config: ok` (exit 0). Corroborated by `src/config.rs`
  `kitty_graphics_enabled` (`terminal.or(experimental).unwrap_or(true)`), herdr's shipped
  `config-reference.json` ("Deprecated compatibility key … terminal takes precedence"), and
  `src/app/mod.rs`'s reload path, which invalidates the graphics decision on an invalid
  `[experimental]` section when only that key supplies the value. Mutation check: the two new
  tests are red against HEAD's scanner (`not ok 4`, `not ok 5`) and green with the fix —
  `node --test test/tui-open-page.test.js`: 20 tests, 19 pass, 1 fail, the failure being the
  pre-existing `package.json` sha256 pin that is already red at HEAD and names no path this
  change edits.
- **If reverted:** a `[experimental] kitty_graphics = false` would be reported as "cannot
  tell", so a failed page would blame the outer terminal when herdr is the thing refusing to
  forward images — the one direction this helper exists to get right.

### 2026-12-04 — Teardown joins the processes it started instead of retrying a removal (swarm-rsw3)

- **Problem:** the scope harness's `close()` threw `ENOTEMPTY: directory not empty, rmdir
  '/tmp/.../unblock-scope-XXXXXX'` in about 2 of 8 full parallel runs, and the failing TEST moved
  between runs (`explainer-answer.test.js:210` and `:347` were both seen) while the error did not.
  `close()` already retried the `rmSync` — 5 x 50 ms — which cannot help: a retry loses the same
  race with a longer fuse, and removing a directory that is still in use is what makes the damage
  land on whichever test is nearby.
- **Cause, measured:** the daemon did not join the processes it started. `scopeRoutes.close()`
  called `answerer.stop()`, which SIGTERMed the answerer children and returned — it never awaited
  an exit — and `postOwner`'s lane-post is deliberately fired without an await. So `daemon.close()`
  resolved, the harness removed the temp root, and a child was still writing into it (the test stub
  writes `runs/*.json`; the lane-post stub appends its log). The same defect also surfaced as an
  uncaught `database is not open` (`ERR_INVALID_STATE`) from `firstText -> stampThread ->
  Store.scopeNotes` in `explainer-answerer.js`: a child's stdout arrived after `store.close()`.
  Observed once in 12 unmodified full runs, in a run whose quiet-tree ENOTEMPTY count was 0/12.
- **Change:** `createAnswerer` now records, for each spawned answerer, a promise for its own
  `close` event (`children` is a Map, not a Set), records `run()` promises and fire-and-forget
  helpers (`track(postOwner(...))`), and `stop()` is async: stop new work, kill, await every child's
  own exit, then await the runs and helpers still in flight. `scope.js` awaits `answerer.stop()` and
  then drains the per-slug `writes` chain before returning, so a queued scope.json rename cannot
  land after the daemon reported closed. `test/scope-harness.js` drops `maxRetries`/`retryDelay`
  entirely: a throw from `rmSync` now means the daemon failed to join something.
- **Why this approach:** one authority — the thing that spawned a process is the thing that knows
  when it exited. Waiting on the child's own exit event is evidence; a bigger retry constant, a
  sleep, or a serialised test file are all the same missing measurement with a different fuse.
  Rejected: raising the retry count/delay; making the harness poll for "no children" (the harness
  cannot see the daemon's children); joining only the answerer and not the lane-post (that leaves
  the second writer, which the second fixture now catches).
- **Tested:** two deterministic fixtures in `test/scope-teardown.test.js` — an answerer that
  ignores SIGTERM and writes into the harness temp root for 600 ms (longer than the old 250 ms
  retry budget), and a lane-post the daemon fires and does not await. On the unmodified tree both
  are red with the writer still alive when `close()` returned, and the first reproduces the bead's
  exact error (`ENOTEMPTY ... rmdir '/tmp/user/1000/unblock-scope-*/writer'`). With the change both
  are green. Full suite `node --test test/*.test.js` repeated 12 times consecutively: red set is
  exactly the four `dompurify` web reds plus `tui-open-page`'s `package.json` byte pin, no
  ENOTEMPTY, no `database is not open`.
- **If reverted:** the suite goes back to a teardown that removes a directory its own child is
  still writing, so the flake returns — and it returns as a moving failure in an innocent test,
  which is exactly the shape the four known web reds absorb as noise.

### 2026-12-04 — A reply finishes its item by identity, not by prefix (swarm-ar8e)

- **Problem:** the `!human && verb === 'reply'` block in `src/scope.js` chose the item to finish with
  `liveItems.list(slug).find(item => item.id.startsWith(`${thread.id}@${to}`))`. Since items became
  per-responder (`${thread}@${to}@${by}`), that prefix names every responder on the comment, so it is
  not an identity test at all.
- **The mechanism, measured:** `liveItems.upsert` does `items.delete(id); items.set(id, item)`, so
  the items Map is ordered least-recently-upserted first, and `.find` over the prefix returns the
  OTHER responder's item. A lane's terminal `done` then lands there and `terminal(previous)` drops
  it, leaving the lane's own item `thinking`/`streaming` forever. `test/live-items-ownership.test.js`
  owns the thread on purpose (responder ON) and pins both shapes: (1) responder already `done` —
  lane item stuck at `thinking` with empty text while the responder keeps its own answer; (2) responder
  still `streaming` (gated stub) — last-writer-wins, the responder's item ends `done` carrying the
  LANE's text and the responder's own answer never lands. Pre-fix, 5 consecutive runs: **0 pass, 2
  fail each** (10/10 instances), and the same two cases were red inside a full-suite traversal.
- **Change:** one definition of an item id, `itemId({ thread, to, by })` exported from
  `src/live-items.js` and used by both `upsert` and the reply block; the reply block now resolves
  `by` synchronously from `paneNames` (the streaming route's own cache — never waits on herdr) and
  upserts `{ id: itemId({ thread, to, by }), thread, to, by, status: 'done' }`. It finishes exactly
  the item its own responder streamed and creates one if it streamed none.
- **Why this approach:** the id already encodes ownership; the defect was matching a prefix of it.
  Rejected: matching the other responder's id deliberately (that is what the code did by accident,
  and it is still not this responder's turn to finish); "last item wins" (still ambiguous while both
  are open, and it re-breaks the sibling file's per-chain assertions); filtering by open status
  (two open items is the case that matters).
- **Tested:** post-fix 8 concurrent copies x 5 rounds = **40/40 pass**; `live-items.test.js` +
  `live-items-fail.test.js` 4-way x 3 rounds = **12/12**; three consecutive full suites (`npm test`,
  511 tests) 503/503/501 pass, the 5 known deterministic reds every run plus two load flakes in the
  third (`ask-auto-remove`'s "fresh asks are not rechecked" clock and `explainer-answer`'s
  `ENOTEMPTY` temp-dir teardown — both 5/5 green in isolation, and neither posts a lane reply).
  FLOOR 502 → 504 for the two added tests.
- **If reverted:** the lane's item never finishes whenever the responder was the most recently
  upserted writer, and the responder's item can end up carrying the lane's text — two responders
  silently closing each other's intent.
- **Found while fixing, NOT fixed here (follow-up bead):** `src/explainer-answerer.js` looks up its
  own item as `${job.threadId}@${job.messageAt}`, which no longer matches any id (it always ends
  `@Responder`/`@Explainer`). So a tool-use `doing` update mid-stream is dropped by the rank guard:
  the "Reading X" line only ever shows before the first text delta. The lookup should use `itemId()`.

### 2026-12-04 — The explainer finds its own item by itemId, not a hand-composed id (swarm-pbn.18)

- **Problem:** `src/explainer-answerer.js` kept its own copy of the item id,
  `${job.threadId}@${job.messageAt}`, and used it to read the item's current status before a
  tool-use `doing` update. Since swarm-ar8e an item id is `itemId({ thread, to, by })`
  (`...@Explainer` for an explainer, `...@Responder` for a scope responder), so the lookup found
  no item, the patch fell back to `thinking`, and `liveItems.upsert`'s rank guard dropped it
  whenever the answer was already `streaming`. The "Reading X" line therefore appeared only if a
  tool call landed before the first text delta; mid-stream it vanished with no error and no log.
- **Change:** import `itemId` from `./live-items.js`; one module-level `ownerOf(scope)` supplies
  `by` to both the upsert in `item()` and the mid-stream lookup. No second id format, no
  formatted-string fallback, and the rank guard is unchanged.
- **Why this approach:** the id already has one definition; the defect was a second copy drifting
  from it. Rejected: re-deriving the `by` suffix inside the answerer, a fallback that tries both
  shapes, and widening the rank guard — accepting both shapes makes the wrong id permanent.
- **Tested:** `test/explainer-answer.test.js`, "a mid-stream tool call shows on the explainer own
  item while it streams", runs with the responder ON (explainer kind). Its stub emits a text delta
  and then the same `Read` tool_use four times (500–2000 ms) while the answer is still open; the
  test asserts a `streaming` item carrying `doing.text === 'Reading reducer.ts'` whose id is
  exactly `itemId({ thread, to, by: 'Explainer' })`, with the streamed partial as its text.
  Pre-fix, the same test is red: `the doing line never landed on a streaming item; items were
  [{"id":"T1@2026-12-04T21:34:51.982Z@Explainer","status":"done","doing":null,...}]` — the
  `@Explainer` suffix in that dump is the drift the lookup missed. Post-fix it is green (773 ms).
  Targeted run of `explainer-answer`, `live-items`, `live-items-ownership`, `live-items-fail` and
  the two responder-edit files: 24/24 pass. One full suite after the change: 515 tests, 507 pass,
  5 fail (the known deterministic reds), 3 skipped.
- **Floor:** the ar8e merge left `scripts/suite-floor.mjs` with two `const FLOOR` declarations
  (511 from swarm-rsw3 and 504 from the ar8e branch), a SyntaxError, so `npm run test:floor` could
  not run at all. Measured on the merged tree before this test: 514 tests. With this regression
  test: 515, so the file now declares `FLOOR = 515` once.
- **If reverted:** a mid-stream tool call silently stops updating the live card; after the first
  text delta the activity line freezes at its last pre-stream value (usually none), which looks
  exactly like an answerer that never had anything to say.
- **Same class found in the sweep, NOT fixed here** (all outside the explainer path):
  `src/scope.js:666` (`scope typing`) hand-composes `${threadId}@${to}@${by}` instead of calling
  `itemId()`; it works today and is the next copy that can drift. `src/scope.js:471` matches by
  prefix (`startsWith`) deliberately — a refused reply fails every open item on the comment — and
  says so in place. `e2e/scope-stub.mjs:84` composes `${thread}@${to}` without the `by` suffix.

### 2026-12-04 — A test that hangs in its after-hooks is invisible to every timeout it declares (swarm-px6q)

- **Problem:** `test/mcp-http.test.js` sat in `ep_poll` at 0% CPU for 13+ minutes inside a full
  traversal while its own `{ timeout: 20000 }` never fired: the body green in ~1.8 s, no failing
  assertion, no stack, the process simply never exited. Three other lanes hit the same shape
  (one at 120 s) before this was fixed.
- **The generalisable sentence, which is the point of this entry:** node's test timeout bounds the
  BODY, not the DRAIN. A file that hangs in an after-hook is invisible to every timeout it
  declares — so the suite reports a hang with nothing wrong in it, and the only visible fact is
  that the process never exits.
- **Mechanism, measured** (8 copies of the file at once; 1 of 32 hung; full capture in
  `/tmp/mcp-hang3.3usU0p/r4c8.hang.txt`):
  1. The body passed in 1775 ms.
  2. The first of three `t.after` hooks ran `await daemon.close()` and then `rmSync(state)`, and the
     `rmSync` threw `ENOTEMPTY`. The entry that survived was
     `unblock-mcp-http-Dfj5u4/pane-hooks.log` containing `pane watcher poll failed` — written by the
     detached `hooks/pane-wake.js` that `watcher()` had spawned (`detached`, `stdio: 'ignore'`,
     `unref`'d, so it belongs to no process's teardown) into the directory `rmSync` was walking.
     `log()` re-created the state directory to write it.
  3. node:test stops running a test's remaining after hooks as soon as one throws (measured
     separately: three hooks, the second threw, the third never ran), so the next
     `t.after(() => child.kill())` never ran at all.
  4. The still-live `node src/mcp.js` child (pid 1828122 at capture, 20 s after the hook failed)
     kept its three stdio pipes open. The file process sat at `wchan=ep_poll`, 6 threads, 0.2% CPU,
     with that child still attached, and no timeout left to fire. The handle is a CHILD that never
     exits, not a socket: `ls -l /proc/<file pid>/fd` showed the daemon's sockets already closed and
     the child's pipes still open.
- **Change:** (i) `test/helpers/bounded.mjs` — `within(label, ms, work)` and
  `joinChild(child, { label, ms })`: signal, await the child's own `exit`, escalate once to SIGKILL,
  otherwise fail naming the pid; every await in a teardown gets a deadline. (ii)
  `mcp-http.test.js`'s three `t.after` hooks become ONE ordered hook — join the child, close the
  readline, `within('daemon.close()', 10 s, …)`, then the removal — with each step inside
  `try/finally`, so no single failure can skip the join. (iii) `hooks/lib.js`'s `log()` no longer
  `mkdirSync`s the state directory: a logging call must not resurrect a directory that teardown
  removed (the same write would undo the daemon's own state-dir-gone exit, swarm-80z).
- **Why this approach:** what was missing was a join, so the fix joins. Rejected: an outer
  `timeout` around every suite invocation (bounds the suffering, names no handle — that is the
  interim mitigation, not the fix); a retry loop around `rmSync` (a retry cannot fix a hang, it
  only burns the outer bound, and it would still leave the child alive); keeping three hooks in a
  "better" order (a throw still skips the rest — the skip IS the defect); `--test-force-exit` on
  `npm test` (it would let any other file's leaked handle exit silently, hiding this class instead
  of failing it, so it stays out); raising the body timeout (the body was green and fast; the hang
  was never in it).
- **Tested:** (a) the helpers themselves: `within('daemon.close()', 300, never)` fails at 300 ms
  naming `daemon.close()`; `joinChild` reaps a SIGTERM-honouring child in 0 ms and a
  SIGTERM-ignoring child at 404 ms for `ms: 400` via SIGKILL — the escalation is bounded, not a
  hope. (b) 8 concurrent copies × 4 rounds = **32/32 green** (pre-fix 31/32, the 32nd the hang
  captured above). (c) **two full traversals at once**: both completed, 514 tests, mcp-http 649 ms
  and 764 ms, 0 `ENOTEMPTY`, 0 orphan `src/mcp.js`; the same experiment on HEAD's tree that day also
  completed (mcp-http 1394 ms) — the hang is intermittent under load, not deterministic, which is
  exactly why the evidence here is process state and wall time rather than a green run. (d) **three
  consecutive solo traversals** after the fix: 53.4 s / 52.9 s / 52.8 s, 514 tests, 506 pass, the
  same five known reds each time, mcp-http 432/864/328 ms, 0 `ENOTEMPTY`, 0 `hookFailed`, 0 live
  `src/mcp.js` afterwards, and the `unblock-mcp-http-*` scratch count unchanged (68 → 68). (e) the
  file alone: 552/554/567 ms, against 425 ms before the join existed (cost: joining the child
  properly instead of orphaning it).
- **Separate from swarm-rsw3, and it does not interact:** rsw3 made `close()` join the children the
  daemon itself spawned, inside `src/scope.js`; this file passed alone in 310 ms throughout, and
  the child in this hang is one the TEST spawned, not one `close()` owns. rsw3's `writeRecursive`/
  `answerer.stop()` path is untouched here.
- **If reverted:** the drain goes back to three hooks where the first one's failure silently
  cancels the child kill, so a single `ENOTEMPTY` (or any other throw in that hook) turns the file
  into a process that never exits, with the whole traversal waiting behind it and no timeout able
  to report it. And `log()` would keep resurrecting a removed state directory, which is the trigger.
- **Found while measuring, NOT fixed here (follow-up bead):** in one run of two traversals at once,
  BOTH traversals stalled for 20+ minutes on `test/ask-auto-remove.test.js` (file process in
  `ep_poll`, its `sleeper()` child `node -e 'process.stdin.resume(); …'` alive the whole time, no
  test result ever emitted). Two concurrent copies of that file alone pass (10/10 each), and a
  re-run of two concurrent traversals on both trees completed, so it is load-triggered and not
  reproduced. It is the same generalisable class — a live child at teardown that no timeout covers
  — in a different fixture, and it needs its own bead rather than a change here.

### 2026-12-04 — The suite's count floor could not run at all (bad merge of swarm-ar8e)

- **Problem:** `scripts/suite-floor.mjs` declared `const FLOOR` twice — `511` (with the "WHY 511"
  paragraph that explains it) and a stale `504` from swarm-ar8e. That is a SyntaxError, so
  `npm run test:floor` failed before running a single test and the 502-test floor it exists to
  enforce has not actually been checked since those two merges landed.
- **Change:** one declaration, `const FLOOR = 511`, with a comment saying why there is only one.
- **Why this approach:** 511 is the value the prose in the file and the `swarm-rsw3` entry both
  describe; 504 is the value ar8e raised the floor to before rsw3 added two tests on top. Lowering
  it to 504 would silently allow seven tests to disappear.
- **Tested:** `node --check scripts/suite-floor.mjs` passes, `npm run test:floor` reports
  `tests 514 (floor 511)`; the suite's own count is 514 in every traversal measured on 2026-12-04.
- **If reverted:** the floor check is a SyntaxError again — a gate that looks configured and cannot
  run, which is worse than no gate because a gate that cannot run reads as "not applicable".
### 2026-12-08 — The MCP update surface made promises it did not keep, in both directions (swarm-5uk3)

- **Problem:** `src/mcp.js`'s `unblock_update` handler and its own `inputSchema` had drifted
  apart, and both directions of the drift were silent. (1) The handler still forwarded
  `add_fields`, `remove_fields` and `replace_fields` — keys C4 removed — so the refusal a
  caller got came from the DAEMON, not from the tool it called; forwarding is what makes the
  refusal depend on which daemon is listening, and a callee that stopped refusing would turn
  the argument into silence. The bead called this "silently ignored"; measured against a real
  daemon at b88fcff32, the callee DID refuse, so the bead's wording was one layer off and the
  forwarding was the actual defect. (2) `ready` and `level` were the reverse: advertised in
  the tool's schema, named in the descriptions and in `page-template.js`, and DROPPED by the
  forward list. Measured: `unblock_update {ticket, ready: true}` answered "nothing to update —
  pass a changed ask property (…)" and the ask stayed in draft, so a page ask could not be
  published over the surface agents actually use. (3) The success sentence read "it now asks: ."
  for every page ask, because a page ask has no field list and the message named one anyway.
- **Change:** `schema.js` exports `REMOVED_FIELD_EDITS` and `removedFieldEditsMessage()`, and
  `validateUpdate` uses them (same bytes, one source). `mcp.js` imports both and refuses those
  three BY NAME before it sends anything, says "Nothing was sent", and names the repair; it
  forwards `ready` and `level`; and its reply names a field list only when the ask has one. The
  SKILL and README say the refusal comes from the tool and writes nothing.
- **Why this approach:** (c) in the bead's terms — the names stay recognised and the caller is
  REFUSED, not deleted. Rejected (a) implementing the fields: C4/C5 removed field edits
  deliberately (page is the form) and the schema refuses them; re-litigating that here would be
  a behaviour reversal smuggled in with a caller fix. Rejected (b) deleting the three forwarded
  keys alone: `mcp.js` picks arguments by name, so a deleted key is DROPPED, which converts a
  named refusal into exactly the silence the bead exists to remove. The list is imported from
  the schema rather than copied, because a second copy is a second derivation that can disagree
  — the defect class this file's C5 entry is about.
- **Tested:** `test/mcp-update-arguments.test.js` (4 blocks). Measured RED on pre-change code
  with the source reverted and the fixture kept: **4 fail / 0 pass**; green after: 4/4. The arms
  drive the real stdio server: a recording callee proves a removed argument is refused with ZERO
  requests (positive control: a legitimate update does arrive, so the zero is a measurement and
  not an unwired recorder); a comparison of the tool's own `inputSchema` with the recorded body
  proves every advertised argument arrives — this arm is what found `level`; a real daemon
  proves `ready` moves a draft page ask to open and `level` lands; and the end-to-end arm proves
  a refused update leaves `why` and `revision` untouched. Full package suite: 519 tests, 511
  pass, 5 known reds (four dompurify web reds + the `package.json` byte pin), 3 skipped.
- **Found while measuring, NOT fixed here:** `unblock_file` over MCP publishes the page ask
  immediately (`src/mcp.js:404-409`, whose own comment says "Park BLOCKS"), so the documented
  "draft until you mark it ready" flow is a no-op for that tool and the operator can be shown an
  unauthored starter page. That is a product decision about when a page enters the queue, so it
  is a follow-up bead rather than part of this change. Also repaired here because this change
  needed it: `scripts/suite-floor.mjs` had the duplicate `const FLOOR` declaration back
  (`515` then `511`), so `npm run test:floor` could not run at all — one declaration, 519, the
  measured count.
- **If reverted:** the MCP update surface drops two advertised arguments again (`ready`, so page
  asks cannot be published over MCP; `level`, silently), forwards three it does not honour so
  the refusal comes from whichever callee is listening, and tells the caller a page ask "now
  asks: ." — three promises the tool makes and does not keep.

### 2026-12-08 — Filing leaves a page ask in draft; park publishes before it waits (swarm-830g)

- **Problem:** `unblock_file` over MCP published the page ask at filing (`src/mcp.js` called
  POST /asks/<ticket>/update {ready:true} whenever the created ask was a draft), so an agent
  that filed and then authored the page had already put an UNAUTHORED starter page in the
  operator's queue, and the documented `unblock_update {ready:true}` publish step was a no-op.
  Its comment borrowed `unblock_park`'s rationale, but park has its own path. Measured end to
  end at c2c54d45a against a real daemon: file -> status 'open' on the next GET and present in
  `/api/asks?profile=*`. Measured in the same probe and NOT assumed: `unblock_park` was the
  opposite defect — it filed a draft and then blocked for up to 24h on a page absent from the
  operator queue, so park waited on a question nobody could see or answer. `unblock list` also
  dropped drafts entirely, which is the objection the decision had to answer.
- **Change:** (b) from the bead. `unblock_file` deletes the auto-publish and REFUSES a `ready`
  argument by name (the swarm-5uk3 rule: an argument a caller passes is honoured or refused,
  never silently discarded); it now returns the page path and says the ask is a draft, naming
  the publish call. `unblock_park` publishes its starter page BEFORE it waits, matching the
  CLI park (`bin/unblock.js`), because a blocking call cannot let anyone author while it holds.
  `unblock list` requests `status=open,answered,bounced,draft`, shows drafts in the default
  band with their own state and no answer link, and prints a draft count even when it is zero
  (a count that appears only when nonzero cannot be told from one the tool never computed).
  `page-template.js`, `skills/unblock/SKILL.md` and `README.md` now say the same thing as the
  code.
- **Why this approach:** (a) would make three shipped documents wrong and delete a real feature;
  (c) would leave one tool doing two things depending on a flag, which is the ambiguity that
  produced the defect. Park cannot adopt file's shape (it blocks) and file cannot adopt park's
  (the page is authored after filing), so the two tools have opposite publish points and the
  docs now name each.
- **Tested:** `test/mcp-file-draft.test.js` (4 blocks) drives the real daemon and the real stdio
  server on scratch state and port 0. Measured RED on base c2c54d45a with the source reverted
  and the fixture kept: **4 fail / 0 pass**; green after: 4/4. Arms: file leaves draft and out
  of the default queue, then `ready:true` publishes (A1/A2); `ready` at filing is refused with
  nothing written, positive control files without it; `unblock list` shows a draft created
  through POST /api/asks, prints its count, and its JSON view carries it (A3); park is observed
  OPEN in the operator queue while it is still blocked, then cancelled to end the wait (A4).
  Wired into `test/run.sh gates` and declared merge in `test/sets.tsv`.
- **Found while measuring, NOT fixed here:** the agent-side check still cannot see its own
  draft — `unblock_check` / `/pending` list only `open` asks (`store.openForAgent`), so an
  agent that forgot to publish is reminded by the operator-visible listing but not by its own
  check call. Also `unblock_file`'s tool description carries a duplicated phrase "set kind:
  'page' set kind: 'page'" — cosmetic, untouched.
- **If reverted:** filing publishes before the page exists again, so an unauthored starter page
  reaches the operator and the documented publish is a no-op; park waits on an invisible draft;
  and a forgotten publish disappears from the only view the operator reads.

### 2026-12-13 — Loopback Origin names match the Host names the daemon serves (swarm-diot4)

- **Problem:** `validateHostHeader` serves loopback Hosts `127.0.0.1`, `localhost`, and `::1`, but
  `validateOriginHeader` accepted only `http://127.0.0.1:<port>` (plus the exact public origin). The
  panel served on `http://localhost:4488` therefore passed Host and was refused `403 invalid origin`
  on every submit, while the same page on `127.0.0.1` worked.
- **Change:** the loopback arm of `validateOriginHeader` now accepts any loopback hostname
  (`127.0.0.1`/`localhost`/`::1`/`[::1]` — `new URL(...).hostname` keeps the brackets on IPv6) at
  exactly the daemon's port, and only when the request Host is itself loopback (`isLoopbackHost`).
  Public-origin exact match, `null`-origin sandbox confinement, and no-Origin handling are unchanged.
- **Why this approach:** aligning the Origin allowance with the Host allowance the daemon already
  serves, at the same port, is the smallest change that fixes the reported path without widening
  CSRF/DNS-rebinding protection — a loopback Origin on the tailnet Host still falls through to the
  exact public-origin comparison and is refused, and an external Origin still 403s. Rejected:
  accepting any loopback Origin regardless of Host or port (a wrong-port origin is not this daemon's,
  and the Host half of the check is what ties the Origin to a loopback request).
- **Tested:** `test/host.test.js` (+2 blocks) drives the real daemon on scratch state and port 0.
  RED pre-fix: **5 pass / 1 fail** — `Host 127.0.0.1 Origin http://localhost:<port>` answered 403
  `invalid origin`; the refusal/control arm passed pre-fix. GREEN post-fix: **6/6**, including
  POST /api/answer with an empty body on loopback Hosts answering 400 `ticket is required` (past
  the origin gate), evil/wrong-port/loopback-on-tailnet/plain-http-public origins answering 403,
  the exact tailnet origin answering 200, and no-Origin answering 200. Full suite
  (`node --test test/*.test.js`): tests 525, pass 517, fail 5, skipped 3 — the five are the known
  reds (explainer-answer-render, the three scope fences, the tui-open-page package.json byte pin);
  FLOOR raised 523→525 in this commit. Live pre-fix probes against the running service confirmed
  the shape without mutation: localhost Origin 403, 127.0.0.1 Origin 200, tailnet Origin 200,
  evil Origin 403, no Origin 200, all on GET /api/health.
- **If reverted:** `http://localhost:<port>` (and `[::1]`) submits return to 403 `invalid origin`
  while 127.0.0.1 keeps working — the reported defect, with the Host/Origin mismatch restored.


### 2026-12-13 — Android origin shapes: slash submit, null panel writes, upper-case Host (swarm-78h1l)

- **Problem:** Tom still got `invalid origin` on Android (ask ub_29hmhs, a page ask) after the
  DIOT4 loopback fix and the leader's exact-tailnet verification. No Android capture exists, so
  every shape was enumerated from code + live probes against 127.0.0.1:4488 (empty-body only) and
  labelled observed/inferred — never as a capture. Observed live: exact tailnet Origin passes on
  both panel (/api/answer → 400 ticket-required) and sandboxed submit (→ 400 EMPTY_SUBMISSION);
  trailing-slash submit (`/submit/`, `/page/` with `Origin: null`) → 403; `Origin: null` on
  POST /api/answer|/draft|/api/client-log → 403 even with a proved tailnet identity; upper-case
  Host → 403 invalid host (`new URL().hostname` lower-cases the Origin side, only the Host side
  refused); `http://` downgrade origin, loopback/IP origins on the tailnet Host, and `file://`
  all 403 (each measured).
- **Change:** confined to `daemon.js`. (a) The sandboxed submit/oembed path regexes tolerate one
  trailing slash — the page form's relative `action="submit"` can resolve with one, and the
  handler routing for the slashed path is a separate pre-existing question (the origin gate no
  longer refuses it). (b) `Origin: null` is admitted on POST /api/answer, /api/draft and
  /api/client-log ONLY when a human identity (proxy or session) is already proved
  (`NULL_ORIGIN_PANEL_SUFFIXES`); an opaque origin cannot carry that identity itself, every
  handler behind the gate re-checks it, and the sandboxed-page confinement is unchanged. (c)
  Hostnames are lower-cased in `validateHostHeader`/`isLoopbackHost` (and symmetrically in
  `proxyIdentity`), matching URL parsing. Wrong/external Origin, `http://` downgrade, loopback-
  on-tailnet, wrong-port and the exact-public-origin rule are all unchanged.
- **Why this approach:** an opaque origin has no serialised value an exact comparison can accept,
  so the choice was refuse-everything (the defect) or admit-by-proved-identity on named routes.
  Rejected: widening `null` generally (an unauthenticated opaque request would then reach handlers
  that trust presence over identity); accepting `http://` public origin (a downgrade tab is not
  this daemon's origin, and secure cookies already require https); accepting the tailnet IP
  (invents an origin the config never named, and the serve mount is hostname-keyed anyway).
- **Tested:** `test/host.test.js` (+1 block, 7 total) drives the real daemon on scratch state.
  RED pre-fix: 6 pass / 1 fail (the Android block); GREEN post-fix: 7/7, pinning slash-submit
  past-gate, null panel writes with identity (400 ticket-required), upper-case Host 200, and the
  surviving refusals (null without identity, null on /api/asks|/api/links|health|cancel, evil
  Origin with identity). Full suite (`node scripts/suite-floor.mjs`): tests 526, pass 518,
  fail 5, skipped 3 — the five known reds; FLOOR 525→526 in this commit. Live pre-fix probe table
  is recorded on bead swarm-78h1l (marker UNBLOCKANDROID-20261213); post-fix live verification is
  the leader's deploy step (`systemctl --user restart unblock.service` + the same curl probes).
- **If reverted:** trailing-slash submits and opaque-origin panel writes with a proved identity
  return to 403 `invalid origin`, and an upper-case Host returns to 403 `invalid host` — the three
  Android shapes above, restored.
- **Addendum (leader review, same tranche):** the gate fix alone left the slashed submit path
  passing the origin gate and then 404ing in `routeTicket` (exact match). `handle()` now strips
  ONE trailing slash from `url.pathname` before any routing (never the root), so gate and handlers
  agree. Measured three-state against the strengthened `host.test.js` arms (which now pin the
  handler verdict 400 EMPTY_SUBMISSION on a real filed page ask, not merely past-the-gate):
  pre-fix daemon 6 pass / 1 fail; gate-only daemon (780284ccb) 6 pass / 1 fail with
  `expected 400, actual 404` on the slashed submit; fixed daemon 7/7. Full suite unchanged:
  tests 526, pass 518, fail 5, skipped 3.


### 2026-12-13 — Ask-quality template in the skill (swarm-kj98y)

- **Problem:** the Dec 13 audit found a filed ask (a Cook ask) incomprehensible to Tom: it
  never said what was asked or why it mattered, in the first lines or anywhere. The skill
  already carried the Dec 13 optional-field rulings (notes always available and never
  mandatory; empty submission accepted — UNBLOCKOPTIONAL/2/3) and the filing rules, but no
  template: nothing ordered an ask's shape, so a filer could satisfy every gate check and
  still file noise.
- **Change:** `skills/unblock/SKILL.md` gains "The shape of a good ask (template)", placed
  after the filing rules and before "Every ask is a page". Six ordered points: (1) first
  lines state what is asked and why it matters; (2) prompts limited to what only he can
  supply — anything fetchable is the filer's to fetch; (3) a deadline (`ttl_seconds` sets
  the ask's expiry, `level` its urgency — both real filing properties, measured in
  `src/store.js`/`src/schema.js`); (4) no answer ever mandatory, empty submission accepted;
  (5) notes always available, never required, never submit-blocking — the Dec 13 rule
  restated, not reintroduced as required-field behaviour; (6) the answer-notice fallback
  when the filing lane is gone (filer lane → its `*-leader` → Overlord's inbox), matching
  the landed UNBLOCKCHAIN routing in `src/pane-notice.js`. Includes the bad ask reshaped
  ("cook thing"/"see bead", no deadline, required notes → a plain-words payment ask with a
  deadline and nothing required) so the shape is concrete. Prose only: no daemon, schema or
  page-template change — every mechanism named already exists.
- **Why this approach:** the defect was in what filers WRITE, and filers read the skill, so
  the template lives there. Rejected: a new gate (the daemon cannot judge comprehension,
  and shape rules that read as validation invite required-field behaviour); a
  page-template change (the starter page is regenerated per ask and cannot carry filing
  discipline). The remaining risk is named, not hidden: whether a given ask reads well is a
  review judgement — CANNOT MEASURE hermetically; it is measured by the operator answering
  or by audit of filed asks.
- **Tested:** `test/skill-template.test.js` (8 arms, one per template requirement plus the
  section's presence/order and the bad-example reshaping) reads the shipped skill and pins
  each load-bearing sentence. RED against the pre-change blob (`git show HEAD:…SKILL.md`):
  0 pass / 8 fail. GREEN post-change: 8/8. Full component suite in this worktree: 531 tests,
  518 pass / 10 fail / 3 skipped — the SAME 10 fails as the pre-change tree (523 tests, 510 pass,
  identical fail list), so the delta is +8 tests / +8 pass and nothing else moved. Floor set to
  the measured 531 here (526 landed does not collect in this worktree: 3 tests uncollectable
  without their deps; arithmetic would be 534 — re-measure at landing). Live-skill verification
  is the
  leader's landing steps; this change was not installed live from the worktree.
- **If reverted:** the skill keeps the Dec 13 optional rules and the gate checks but loses
  the ordered template and the bad→good reshaping — a filer can again satisfy every check
  and file an ask whose first lines say nothing, with no sentence in the skill to point to.

### 2026-12-13 — Web Push notifications for new asks (swarm-ziih8)

- **Problem:** the operator had to watch the Unblock panel for a new ask. Tom asked
  (2026-12-13) for push notifications on the phone browser/PWA when an ask arrives.
- **Change:** VAPID keypair generated on first start into
  `~/.pi/agent/secrets/unblock-vapid-private.json` (0600, O_EXCL; overridable by
  `vapid_private_key_file` / `UNBLOCK_VAPID_PRIVATE_KEY_FILE`), public key served only
  to a proved human at `GET /api/push/vapid-public-key`. Subscriptions persist per
  human identity (tailnet login or session login — never the agent bearer) in a new
  `push_subscriptions` table. `POST`/`DELETE /api/push/subscriptions` share the
  approval-write identity rule (`requireHumanPath`); payloads are validated (https
  endpoint, 65-byte P-256 `p256dh`, `auth` ≥16 bytes) and secrets are never echoed.
  Sending fires when an ask starts waiting: approval asks at filing, page asks when
  marked ready (drafts never push). The panel header gains a **Notify me** button —
  subscription happens only on that click, never on page load; the service worker
  (`web/public/service-worker.js`, root scope, no fetch handler/caching) displays
  pushes and focuses the queue on tap. `src/push.js` implements VAPID (ES256 JWT,
  RFC 8292) and aes128gcm payload encryption (RFC 8291/8188) with stdlib crypto.
- **Why this approach:** no new runtime dependency — the component's install story is
  "clone and it runs", and `web-push` would have been its first runtime dependency;
  both halves are stdlib-sized. Rejected: adding `web-push` (MIT, well-tested) to buy
  key handling; a separate subscription file beside the queue db (the store's 0600
  discipline and identity keying already exist); pushing at page-draft filing
  (the operator cannot answer a draft, so the push would announce nothing actionable);
  a manifest (installability is a nice-to-have the brief marks optional, and iOS
  push needs an installed PWA regardless — recorded as CANNOT MEASURE for the phone).
  A first version of the encryption used the older aesgcm context
  (`WebPushInfo\0` + length-prefixed keys, `Content-Encoding: aes128gcm\0\x01`
  nonce): encrypt and a copied decryptor agreed, and pywebpush/http_ece refused
  both directions. The correct aes128gcm derivation (`WebPush: info\0`, no length
  prefixes, `Content-Encoding: nonce\0`) is now pinned by a test decryptor written
  from the spec text and cross-checked against pywebpush during development.
- **Tested:** `test/push.test.js` (10 tests) RED before the implementation existed
  (module absent), GREEN after: key file 0600 and public-key route human-only
  (bearer 403 `HUMAN_ONLY`, anonymous 401); subscribe validation and identity/host/
  origin refusals including an opaque origin without identity and a wrong-port
  loopback origin (the swarm-78h1l / swarm-diot4 gates, unchanged); send-on-ready
  with the captured request decrypted receiver-side and the VAPID JWT verified
  against the served public key; 410 pruning; identity-scoped unsubscribe; an empty
  page submission still accepted (no required-fields regression); store upsert/
  identity scoping; key-absent and disabled degradation (no send, no throw, no file);
  config keys including refusing an invalid `vapid_subject`. Interop: pywebpush
  encryption decrypts with this implementation and this implementation's encryption
  decrypts with pywebpush/http_ece (development check, both directions).
  `npm run web:build` passes and emits `dist/service-worker.js`. Full suite:
  543 tests collected (floor raised 531 → 543, measured), 534 pass / 6 fail / 3
  skipped. The six failures are identical at baseline HEAD (verified by running the
  six files on a detached pre-change worktree: same six names, same counts) —
  lane-post answer, page-asset sandbox, stale-recheck, the `package.json` byte pin
  (the known red the floor names), v2 approval gate, voice accept-all. None is
  introduced here; `package.json` was not touched.
- **If reverted:** phones get no push; `/api/push/*` 404s, the panel's Notify button
  disappears with the UI change, and the queue db gains an unused table that the
  next migration leaves in place harmlessly. Asks, answers and the Dec 13
  no-required-fields rule are unaffected either way. Real delivery to Tom's phone
  is CANNOT MEASURE from a worktree — it is the leader's live-verify leg.

### 2026-12-16 — Open asks survive their filing origin (swarm-1l8xs)

- **Problem:** Dingaling (operator-facing) asks were cancelled with
  `close_reason='origin_finished'` when the filing lane was idle-suspended
  by rez, even though a filed ask is operator-queue work that must outlive
  any single lane turn.
- **Root cause (evidence):** the lifecycle sweep in `src/daemon.js` (old
  line 1995) computed, for every open ask with a verified origin,
  `starts !== null && hasVerifiedPid(ask.origin) && !sameProcess(pid,
  pid_start, starts) ? 'origin_finished' : await deadReference(ask)` and
  then `store.autoClose(ticket, reason)`. `hasVerifiedPid`
  (`src/origin-process.js:63`) requires `pid_verified===true`, a pane_id,
  an integer pid > 1 and a string `pid_start`; `verifiedOrigin`
  (origin-process.js:44-60) records `pid`/`pid_start` (from `ps
  -o lstart=`) only after proving the pid is a foreground agent of the
  named pane. `sameProcess` (origin-process.js:95-98) is
  `kill(pid,0)` succeeds AND the current `ps` start time still equals
  the recorded one. rez suspend does not SIGSTOP the lane: it stops the
  pane's processes and starts a keeper holding the pty
  (yellowstone `src/apps/rez/suspend.go`: `paneSignal` /
  `waitForExit(before.pids)`, then `startKeeper`), so the filed pid
  vanishes from `ps` (or is reused with a new start time) — exactly the
  "finished" signal the sweep keyed on. Idle, retire and session end all
  reach the same state. The defect is conceptual, not a pid-reuse bug:
  pid liveness was used as ask liveness, but a filed ask has no waiting
  process; the operator queue is its owner.
- **Other auto-close callers checked:** `store.autoClose` has exactly one
  production caller (the sweep line above, now the `deadReference`
  reasons `path_gone`/`link_closed`/`thread_resolved` only).
  `store.sweepOne` expires open asks past their visible `expires_at`
  (filed `ttl_seconds`) and orphans uncollected answered `park` asks —
  both untouched. Explicit `POST /api/asks/:ticket/cancel`
  (`store.cancel`, daemon.js:1704ff) is the operator/filer exit and is
  unchanged, including its reason/actor recording (swarm-j545).
  `routeFinished` (answered asks) never cancelled; it only routes the
  answer, and still does. No other caller reads `origin.pane_id`/`pid`
  to close an open ask.
- **Change:** `src/daemon.js` sweep only. Deleted the
  `origin_finished` arm: an open ask's sweep reason is now exactly
  `await deadReference(ask)`. Removed the now-unused `processStarts`/
  `sameProcess`/`hasVerifiedPid` imports from daemon.js.
  `verifiedOrigin`/`hasVerifiedPid`/`sameProcess` stay exported in
  `src/origin-process.js` (filing-time verification and keep-claims
  still use `verifiedOrigin`; the helpers remain available and are not
  deleted, to avoid churn outside the defect). The verified pid remains
  recorded on the ask for routing (`answerNoticeChain`/`originFinishedNotice`)
  and `keep` claims. No schema change, no migration.
- **Rule for abandoned asks (named, not silent):** an open ask now closes
  itself only when (a) a `deadReference` fires — its permission path is
  gone, a referenced PR/issue merged/closed, or its scope thread resolved;
  (b) its filed `ttl_seconds` expires (visible `expired` state via
  `sweepOne`); or (c) someone explicitly cancels it (operator panel or
  filer `unblock cancel`/`unblock_cancel`, recorded with reason and
  actor). Failing those, the existing no-reply recheck still sets it aside
  (`set_aside_reason='no_reply'`, status stays `open`, still findable via
  `unblock list --aside` and the API) and the weekly decide-or-drop
  demotion still applies. Nothing is silently kept forever without a
  visible surface: aside/weekly states are the operator's decide-or-drop
  list, and `keep` is the explicit rescue. Unrelated protections
  untouched: wrong-Origin 403 for the web UI, kept/listed visibility.
- **Why this approach:** the ask belongs to the operator queue, so origin
  process death can no longer be an ask-lifecycle signal at all. Rejected:
  (1) keep auto-cancelling only after a grace period / only when the pane
  is gone — rez suspend keeps the pane (keeper holds it), retire removes
  it, and a grace period still cancels asked-for work the operator has
  not seen, just later; (2) treat SIGSTOP/sleeping pids as alive — rez
  suspend kills the pid rather than stopping it, so there is nothing to
  detect, and pid reuse would still false-positive; (3) restrict the
  arm to `kind==='park'` — park and file/page are both operator-facing
  once published, an answered park already orphans claimably, and a
  kind split would reintroduce the same loss for file/page asks filed
  from short-lived CLI processes (the original "done scenario");
  (4) a DB schema flag (e.g. `durable=1`) — unnecessary: the rule is
  uniform for every open ask, so it needs no per-row state.
- **Tested (hermetic, scratch state only):** RED first in
  `test/ask-auto-remove.test.js` — the "done scenario" short-lived-filer
  test rewritten to assert the ask stays `open`, unclosed, listed in the
  web queue / today's queue / `unblock list`, and counted by the queue
  stream after the filer exits; plus a new arm: verified pi origin is
  SIGSTOPped (suspended), SIGCONTed (resumed), then stopped for good
  (finished/retired) with a sweep after each step — the ask stays open
  throughout and listed, and an explicit `POST /cancel` with reason and
  actor still cancels it. RED against pre-fix daemon: **8 pass / 3 fail**
  (the two new durability arms — ask cancelled `origin_finished` — plus
  the pre-existing "answer to an ask whose origin is gone goes to the
  owner pane by lane-post" failure, test 10, which fails identically
  before and after this change and is named in the baseline known reds).
  GREEN on the touched suites (`node --test test/ask-auto-remove.test.js
  test/cancel-reason.test.js`): **17 pass / 1 fail** — both new arms pass,
  all `deadReference`, keep/claim, SSH, recheck and cancel-reason arms
  pass; the single failure is that same pre-existing test 10. Suite floor
  543 → 544 for the one net-new test block, measured on this tree.
  `test/cancel-reason.test.js` still pins `store.autoClose(ticket,
  'origin_finished')` as a store-level reason-recording contract — the
  store method is unchanged; only the sweep caller that produced that
  reason is removed.
- **Synthetic-live-verify PLAN (leader-owned, NOT executed here):** after
  leader lands/deploys this commit and restarts the live unblock service:
  (1) from a suspendable lane, file a clearly-marked synthetic test ask
  (e.g. title prefixed `SYNTHETIC TEST swarm-1l8xs — withdraw after
  verify`); (2) record its ticket and confirm it is listed/open in the
  operator queue; (3) idle/suspend that lane with rez (and, if safe,
  retire it); (4) wait at least two sweep intervals and prove via the
  live queue/API that the ask is still `open` with no
  `close_reason='origin_finished'`; (5) withdraw it cleanly with an
  explicit cancel naming the synthetic purpose; (6) record ticket,
  timestamps and queue reads on swarm-1l8xs. Bead closes only after that
  deployed + live-verified evidence exists.
- **If reverted:** any open ask whose verified filer pid exits, is
  stopped by rez suspend, is retired, or whose session ends is cancelled
  `origin_finished` on the next sweep and disappears from `unblock list`
  and the web queue — the Dingaling loss this entry fixes returns
  verbatim, including for asks filed from short-lived CLI processes.
  CANNOT MEASURE here: live rez suspend of a real Dingaling lane against
  the deployed daemon — that is the leader's synthetic-live-verify leg
  above, by design.
