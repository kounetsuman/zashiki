/**
 * Runs async tasks one after another: each starts only once the previous one has settled, whether it
 * succeeded or failed. The returned promise settles with the task's own outcome.
 */
export function createSerialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task);
    tail = run.catch(() => {});
    return run;
  };
}
