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

(none yet — entries are appended going forward, not backfilled)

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
- **Change:** Fixed all 18 by cause, never by deleting or weakening a test: (1) four whole-file failures were `Cannot find package 'dompurify'` from `web/src/scope/markdown.ts` — `dompurify` is now a pinned root devDependency so one `npm ci` at the component root covers the suite (`web/package.json` still owns the app dependency); (2) `scope-ask-pick`'s stub printed a literal `\x1f` because `/bin/sh` printf has no `\x` escape — POSIX `\037`; (3) `scope-pm-approve` relayed an approval at a fixed 2026-10-01 timestamp, now outside the daemon's 30-day hindsight window — the relay time is relative to the run and the ET label is computed from it; (4) `scope-react`, `scope-images` and `scope-read-by` ran with the responder ON and no answerer on the machine, so a failed responder posted a hand-off that displaced the note under test — their fixtures now say `answerer: 'off'` explicitly; (5) `permission-autoallow` used the fixture author's macOS checkout path and a case-variant root; the checkout is derived from `import.meta.url` and protected roots compare case-insensitively (portable fail-closed); (6) `voice-stories` asserted a `gh` path inferred from the machine — the test names its binary, and the daemon's last-resort fallback is `gh` on PATH instead of `/opt/homebrew/bin/gh`; (7) `tui-wrap` expected the field hint to read `next field`, which it now does.
- **Why this approach:** Each failure was environmental in a way that could be made explicit (a dependency declared, a shell escape made POSIX, a timestamp made relative, a responder absence declared, a path derived, a binary named). Rejected: skipping the files, relaxing assertions, or adding a "test mode" to the product.
- **Tested:** each file green individually; the full suite's failing-name set is empty at the end of this branch (was 18), and the clean-worktree run with `npm ci` reproduces green.
- **If reverted:** the suite is red again at HEAD and every future change lands against an unknown baseline.

