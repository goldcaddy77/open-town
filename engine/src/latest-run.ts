/**
 * Lets only the newest of a series of background runs go on. `begin()` starts a run and stops every earlier one;
 * `cancelAll()` stops the one running without starting another (a forced change is about to redo its work).
 * The viewer's walking ground step uses it: a stopped run is closed by `runSlices`, which leaves its pieces made.
 */
export function latestRun(): { begin(): () => boolean; cancelAll(): void } {
  let newest = 0;
  return {
    begin() {
      const mine = ++newest;
      return () => mine === newest;
    },
    cancelAll() {
      newest++;
    },
  };
}
