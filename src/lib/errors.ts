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

/**
 * Whether a failed router call means "this thing is not on the router" (so the UI may say
 * "not installed"/"not set up"), as opposed to a failure to read it (timeout, no answer, internal
 * error), which must be shown as an error with Retry (Phase 5, U-X5).
 * - JSON-RPC -32000 "Object not found", -32601 "Method not found" (uhttpd-mod-ubus)
 * - ubus status 3 METHOD_NOT_FOUND, 4 NOT_FOUND (rpcd: e.g. `uci get` of a config file that does not exist)
 */
export function isNotPresent(e: unknown): boolean {
  const c = errorCode(e);
  return c === -32000 || c === -32601 || c === 3 || c === 4;
}

/** Whether a failed router call was refused by the rpcd ACL (ubus PERMISSION_DENIED 6, JSON-RPC -32002 "Access denied"). */
export function isDenied(e: unknown): boolean {
  const c = errorCode(e);
  return c === 6 || c === -32002;
}
