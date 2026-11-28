// pixel's bootstrap loads its app with require(path.resolve(entry))
// (node_modules/@zenbu-labs/pixel/dist/bootstrap.js:74). The real app,
// pixel-app.mjs, is ESM with genuine top-level await, so that require throws
// ERR_REQUIRE_ASYNC_MODULE before anything renders and the pane dies.
//
// So pixel is pointed at this CJS shim, which hands off through dynamic
// import(). That works on every Node the fleet runs; relying on require(esm)
// would depend on a Node minor. The real app stays ESM: it is also the spike's
// app and what the docs reference.
//
// argv is untouched by the hand-off, so pixel-app.mjs still reads the page URL
// from process.argv[2] exactly as it did when it was the entry.
import('./pixel-app.mjs').catch((error) => {
  // Leave the reason in the pane, then exit non-zero. The launcher also watches
  // for this and closes the pane, so the person gets the link plus the reason
  // instead of a dead pane.
  console.error('[unblock] pixel app failed to start:', error?.stack || error)
  process.exit(1)
})