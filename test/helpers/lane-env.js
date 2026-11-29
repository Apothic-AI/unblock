/**
 * The env a test gives a child that spawns the CLI.
 *
 * Tests run inside a lane, so the test process inherits that lane's HERDR_*
 * identity and UNBLOCK_* origin hints. A CLI spawned with `{ ...process.env }`
 * therefore attributes its ask to a LIVE operator pane: the ask is reachable by
 * a pane that did not ask, and the operator gets a queue entry a test created
 * (swarm-a66, specimen origin.pane_id w1K:p1 from test/cli.test.js).
 *
 * Scrubbing is explicit and test-side, because the CLI is right to read its own
 * lane's identity when a real lane runs it. A test that wants an identity must
 * pass it in `extra` — then it is asserted against, not inherited by accident.
 */
const LANE = [
  'HERDR_PANE_ID', 'HERDR_SESSION_ID', 'HERDR_TAB_ID', 'HERDR_WORKSPACE_ID', 'HERDR_LANE_NAME',
  'CLAUDE_SESSION_ID', 'PI_ROOMS_NAME', 'LANE_NAME', 'UNBLOCK_LANE_NAME', 'UNBLOCK_ORIGIN_PID',
]

export function cliEnv(extra = {}) {
  const env = { ...process.env }
  for (const key of LANE) delete env[key]
  return { ...env, ...extra }
}