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
