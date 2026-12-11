/**
 * `task` run at most once at a time. A call while it runs queues one more run after it, however
 * many calls arrive meanwhile: a burst of triggers costs two runs, not one each, and the last run
 * starts after the last trigger, so nothing that asked for it is missed. A failure is the task's
 * own to report; it never stops the next run.
 */
export function coalesce(task: () => Promise<unknown>): () => void {
  let running = false;
  let queued = false;
  const run = (): void => {
    if (running) {
      queued = true;
      return;
    }
    running = true;
    void task()
      .catch(() => undefined)
      .finally(() => {
        running = false;
        if (queued) {
          queued = false;
          run();
        }
      });
  };
  return run;
}
