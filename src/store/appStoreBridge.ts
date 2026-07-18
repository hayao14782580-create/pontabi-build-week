// Small event bridge shared by AuthStore and AppStore. Keeping it separate
// prevents AuthStore from importing the full AppStore module during startup.

let resetCallback: (() => void) | null = null;
let postLoginSyncCallback: (() => void) | null = null;

export function registerResetCallback(callback: () => void): void {
  resetCallback = callback;
}

export function triggerReset(): void {
  resetCallback?.();
}

export function clearResetCallback(): void {
  resetCallback = null;
}

export function registerPostLoginSync(callback: () => void): void {
  postLoginSyncCallback = callback;
}

export function triggerPostLoginSync(): void {
  postLoginSyncCallback?.();
}

export function clearPostLoginSyncCallback(): void {
  postLoginSyncCallback = null;
}
