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


