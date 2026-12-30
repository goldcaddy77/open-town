// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

/** Synchronous boundaries drain exactly the same passes as the cooperative loader. */
export function finishSteps<T>(work: Generator<void, T>): T {
  let step = work.next()
  while (!step.done) step = work.next()
  return step.value
}
