type Listener = (ready: boolean) => void;

let ready = false;
let waiters: Array<() => void> = [];
const listeners = new Set<Listener>();

export function isSubscriptionReady(): boolean {
  return ready;
}

export function markSubscriptionChecking(): void {
  if (!ready) return;
  ready = false;
  listeners.forEach((listener) => listener(false));
}

export function markSubscriptionReady(): void {
  if (ready) return;
  ready = true;
  const pending = waiters;
  waiters = [];
  pending.forEach((resolve) => resolve());
  listeners.forEach((listener) => listener(true));
}

export function waitForSubscriptionReady(): Promise<void> {
  if (ready) return Promise.resolve();
  return new Promise((resolve) => waiters.push(resolve));
}

export function subscribeSubscriptionStatus(listener: Listener): () => void {
  listeners.add(listener);
  listener(ready);
  return () => listeners.delete(listener);
}
