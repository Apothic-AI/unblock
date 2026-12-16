#!/usr/bin/env node
/**
 * The suite's count floor.
 *
 * There was no enforced floor before this file: 597 appeared only as prose in
 * DECISIONS.md, so a run that quietly stopped collecting tests looked exactly
 * like a run with fewer failures. This is the floor, in one place, checked.
 *
 * WHY 502
 *   The 2026-12-03 operator ruling (swarm-c8cv) retired the fixtures whose
 *   subject is the field-ask machinery the page-only redesign removes. That is
 *   95 test blocks across 14 files, and the retirement is itemised in
 *   DECISIONS.md. 597 measured before, 502 after: the floor is a count proxy,
 *   and 95 fewer is removed obsolete assertions, not lost coverage — the
 *   behaviour they covered no longer exists.
 *
 *   It is not 492 (597 - 105) because 105 was the number of FAILING test
 *   entries, and 10 of those were not separate tests: three were aggregate
 *   parents (`daemon API contract`, `live asks`, and the send-retry parent) and
 *   seven covered behaviour that is still alive and went green when the fixture
 *   filed the only shape a client may now file — a page (tui-origin-line 5,
 *   tui-open-page 1, rails-sync-guard 1). A floor of 492 would let those seven
 *   disappear unnoticed, which is the exact regression the floor exists to
 *   catch.
 *
 * HOW TO USE IT
 *   `npm run test:floor` runs the suite once and compares the total node
 *   reports. It is deliberately separate from `npm test`: running the whole
 *   suite twice per change costs minutes for a number that only moves when a
 *   test is added or removed.
 *
 *   Adding tests raises the total; raise FLOOR in the same commit. Removing a
 *   test is a decision: record it in DECISIONS.md and lower FLOOR there and
 *   here, in that commit, together. Never lower FLOOR to make a red run pass —
 *   the floor counts tests, it does not count passes, and the four known
 *   `dompurify` web reds plus the live-items flake are expected to be red.
 *
 * WHY 515 (2026-12-04)
 *   The floor is a measured count, not arithmetic on a branch. At the merge of swarm-ar8e
 *   (0ba070a49) this file held two declarations — 511 from swarm-rsw3 and 504 from the ar8e
 *   branch — which is a SyntaxError, so `npm run test:floor` could not run at all; the duplicate
 *   also hid that neither number was the merged tree's count. Measured on the merged tree: 514
 *   tests (506 pass, the known reds, 3 skipped). swarm-pbn.18 adds the explainer doing-line
 *   regression, so the floor is 515.
 *
 * WHY 511 (2026-12-04)
 *   The two deterministic teardown fixtures in `test/scope-teardown.test.js` (swarm-rsw3) add two
 *   test blocks to the 509 the suite reported before them. A fixture that proves an ordering must
 *   be counted like any other test, or it can be dropped in a refactor and the flake returns.
 *
 *   `dompurify` web reds plus `tui-open-page`'s `package.json` byte pin are
 *   expected to be red. (This line used to name "the live-items flake"; that
 *   was fixed in swarm-4qud, so it was describing a red that no longer occurs.)
 */
import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

// MEASURED AGAIN 2026-12-08 (swarm-830g): 523 tests on the tree that adds
// test/mcp-file-draft.test.js (519 + 4) — suite-floor printed "tests 523, pass 515, fail 5,
// skipped 3", the five being the known reds above.
// MEASURED AGAIN 2026-12-13 (swarm-diot4): 525 tests on the tree that adds the
// test/host.test.js Origin arms (523 + 2) — the full suite printed "tests 525, pass 517, fail 5,
// skipped 3", the five being the known reds above.
// MEASURED AGAIN 2026-12-13 (swarm-78h1l): 526 tests on the tree that adds the
// test/host.test.js Android Origin arm (525 + 1) — the full suite printed "tests 526, pass 518,
// fail 5, skipped 3", the five being the known reds above.
// MEASURED AGAIN 2026-12-13 (swarm-kj98y): this worktree collects 531 tests
// (523 pre-change + 8 new from test/skill-template.test.js, which measured
// 8 pass post-change and 0 pass / 8 fail against the pre-change SKILL.md blob).
// The landed 526 does not collect here: 3 tests are uncollectable in this
// worktree environment (files failing to load without their deps), so the
// floor is set to the MEASURED 531 on this tree, not the arithmetic 534 —
// a floor above what this tree collects fails the gate for an environment
// reason. Leader: re-measure on the landing tree; if it collects 534 there,
// raise FLOOR to 534 in the landing commit.
// MEASURED AGAIN 2026-12-13 (swarm-ziih8): 543 tests on this tree — the
// kj98y 531 was set in a worktree collecting fewer files; this trunk collects
// 533, plus 10 new from test/push.test.js (VAPID key handling, subscribe
// validation and identity refusal, send-on-ready with receiver-side
// decryption, 410 pruning, unsubscribe, store persistence, key-absent
// degradation, config keys, and the empty-submission regression arm).
// Six failures measured identical at baseline HEAD (lane-post answer,
// page-asset sandbox, stale-recheck, package.json byte pin, v2 approval
// gate, voice accept-all) — none introduced by this change; the package.json
// pin is the known red named above. Leader re-measures on the landing tree.
// MEASURED AGAIN 2026-12-16 (swarm-1l8xs): 544 tests on this tree — the
// 543 above plus 1 net-new block in test/ask-auto-remove.test.js pinning
// that a suspended-then-finished origin never cancels its ask (the done-
// scenario block was rewritten in place, not added). Leader re-measures
// on the landing tree.
const FLOOR = 544

// The paragraph at WHY 511 records the swarm-px6q find: a bad merge of swarm-ar8e left a
// second, stale `const FLOOR = 504` here, which is a SyntaxError, so `npm run test:floor`
// could not run at all and the count check was silently absent. MEASURED AGAIN 2026-12-08
// (swarm-5uk3): the same defect had returned as `const FLOOR = 515` followed by
// `const FLOOR = 511`, so `node scripts/suite-floor.mjs` died with "Identifier 'FLOOR' has
// already been declared" and the floor had been absent for as long as that pair sat here.
// One declaration, and it is a MEASURED count. 519 was measured on the tree that adds
// test/mcp-update-arguments.test.js (515 + 4, and the measurement agrees with the
// arithmetic — a floor that was never measured is a guess about coverage).
const root = fileURLToPath(new URL('..', import.meta.url))
const files = readdirSync(join(root, 'test')).filter((name) => name.endsWith('.test.js')).sort()

const child = spawn(process.execPath, ['--test', ...files.map((name) => join('test', name))], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'inherit'],
})
let out = ''
child.stdout.setEncoding('utf8').on('data', (chunk) => { out += chunk })
child.on('close', (status) => {
  const number = (label) => {
    const match = out.match(new RegExp(`^# ${label} (\\d+)$`, 'm'))
    return match ? Number(match[1]) : null
  }
  const tests = number('tests')
  const pass = number('pass')
  const fail = number('fail')
  const skipped = number('skipped')
  if (tests === null) {
    console.error('suite-floor: node printed no "# tests" line; the runner did not run')
    process.exit(2)
  }
  console.log(`suite-floor: tests ${tests} (floor ${FLOOR}), pass ${pass}, fail ${fail}, skipped ${skipped}`)
  if (fail) console.log('suite-floor: failures are expected for the four dompurify web reds and tui-open-page\'s package.json byte pin; this check counts tests, not passes')
  if (status !== 0 && tests >= FLOOR) console.log(`suite-floor: the runner exited ${status}; the count is above the floor, so this is a test failure, not lost coverage`)
  if (tests < FLOOR) {
    console.error(`suite-floor: ${FLOOR - tests} test(s) below the floor. If a retirement was intended, record it in DECISIONS.md and lower FLOOR in the same commit; a filter that matches nothing prints "ok" and must not look like a pass.`)
    process.exit(1)
  }
  process.exit(tests >= FLOOR ? 0 : 1)
})
