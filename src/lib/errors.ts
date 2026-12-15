// Turning a thrown value into text for the UI.

/** The message of a thrown value (an Error, or any object with a non-empty `message`), else `fallback`. */
export function errorText(e: unknown, fallback: string): string {
  if (typeof e === 'object' && e !== null && 'message' in e) {
    const msg = (e as { message: unknown }).message;
    if (typeof msg === 'string' && msg) return msg;
  }
  return fallback;
}
