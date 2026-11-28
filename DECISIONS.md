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
