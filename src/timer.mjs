export function scheduleTimeout(callback, delayMs) {
  return globalThis.setTimeout(callback, delayMs);
}
