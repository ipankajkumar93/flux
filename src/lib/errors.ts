// Turning a thrown value into text for the UI.

/** The message of a thrown value (an Error, or any object with a non-empty `message`), else `fallback`. */
export function errorText(e: unknown, fallback: string): string {
  if (typeof e === 'object' && e !== null && 'message' in e) {
    const msg = (e as { message: unknown }).message;
    if (typeof msg === 'string' && msg) return msg;
  }
  return fallback;
}

/** The `code` of a thrown value (UbusError, JSON-RPC error), or undefined. */
export function errorCode(e: unknown): unknown {
  return typeof e === 'object' && e !== null && 'code' in e ? (e as { code: unknown }).code : undefined;
}

/** The `name` of a thrown value (e.g. 'AbortError'), or undefined. */
export function errorName(e: unknown): unknown {
  return typeof e === 'object' && e !== null && 'name' in e ? (e as { name: unknown }).name : undefined;
}
