// Bounded joins for test teardown.
//
// WHY THIS EXISTS (swarm-px6q, measured 2026-12-04). Node's test timeout bounds the test
// BODY, not the DRAIN. A file whose body passes and whose after-hook never settles is
// invisible to every timeout it declares: the run reports no failure, the process never
// exits, and the only visible fact is that the whole traversal hangs — 13+ minutes in
// ep_poll at 0% CPU for test/mcp-http.test.js while its own { timeout: 20000 } sat idle.
//
// A hang can also arrive with no failing await at all, because node:test stops running a
// test's remaining after hooks as soon as one throws (measured: three t.after hooks, the
// second throws, the third never runs). In mcp-http.test.js the first hook removed the
// state directory while a spawned `node src/mcp.js` was still alive; the rmSync threw
// ENOTEMPTY, the `child.kill()` hook never ran, and that child's stdio pipes kept the test
// process in ep_poll until something outside killed it.
//
// So: every await in a teardown goes through `within`, and every child is reaped with
// `joinChild`. An unbounded join is not allowed in a teardown — a retry cannot fix a hang,
// it only burns the outer bound — and each failure names what it waited for and for how long.

/**
 * Await `work` (a promise or a function returning one) for at most `ms`, then fail saying
 * what did not settle. The timer is always cleared, so a fast settle leaves no timer behind
 * to keep the process alive.
 */
export async function within(label, ms, work) {
  const pending = typeof work === 'function' ? Promise.resolve().then(work) : Promise.resolve(work)
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`bounded drain: ${label} did not settle within ${ms} ms`)), ms)
  })
  try {
    return await Promise.race([pending, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Signal a child we spawned and wait for it to actually be gone, escalating once to
 * SIGKILL. Fails with the pid it could not reap rather than leaving a pipe open behind a
 * test that has otherwise passed.
 */
export async function joinChild(child, { label = 'child', ms = 5000 } = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const pid = child.pid
  child.kill('SIGTERM')
  try {
    await within(`${label} (pid ${pid}) to exit after SIGTERM`, ms, new Promise((resolve) => child.once('exit', resolve)))
  } catch {
    child.kill('SIGKILL')
    await within(`${label} (pid ${pid}) to exit after SIGKILL`, 2000, new Promise((resolve) => child.once('exit', resolve)))
      .catch(() => { throw new Error(`bounded drain: ${label} pid ${pid} was still alive after SIGTERM + ${ms} ms and SIGKILL`) })
  }
}
