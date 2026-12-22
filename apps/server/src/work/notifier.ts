/**
 * Who wants to know that Work was written (spec §6.3): the alert job of the sidecar asks to be told after each write, so a
 * new alert is noticed at once and not a minute later. The router announces every successful write; nothing here touches
 * the database, so the router can import it without loading the job.
 */

type Listener = () => void;
const listeners = new Set<Listener>();

/** Registers a listener; the function returned removes it. */
export function onWorkWrite(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A write to Work has been answered. A listener that throws is a listener's problem: the request is already answered. */
export function announceWorkWrite(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // The job reports its own failures, by kind only.
    }
  }
}
