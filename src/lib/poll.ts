// Bounded polling for "wait until the router says X" steps (after a restore, an update, a reload).

/** Calls `probe` every `stepMs` until it resolves true or `budgetMs` runs out; probe errors count as "not yet". */
export async function pollUntil(probe: () => Promise<boolean>, budgetMs: number, stepMs = 3_000): Promise<boolean> {
  const until = Date.now() + budgetMs;
  for (;;) {
    if (await probe().catch(() => false)) return true;
    if (Date.now() + stepMs > until) return false;
    await new Promise((r) => setTimeout(r, stepMs));
  }
}
