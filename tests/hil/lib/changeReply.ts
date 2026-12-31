// Changes what the router answers to one ubus call, on its way to the page. For states of a router that the lab cannot
// have (a scan that finds nothing, three radios). The page's code is the real one, only the data is made up.
import type { Page } from '@playwright/test';

interface Rpc {
  id: number;
  params?: [string, string, string, Record<string, unknown>];
  result?: [number, unknown?];
}

/** `change` gets the arguments and the real answer and returns the one the page sees. Returns the number of changed answers. */
export async function changeReply(page: Page, object: string, method: string, change: Change): Promise<() => number> {
  const [n] = await changeReplies(page, [[object, method, change]]);
  return n!;
}

type Change = (args: Record<string, unknown>, data: unknown) => unknown;
/** Several answers at once. One route for all: the page may ask for them in the same request, and only one route answers it. */
export async function changeReplies(page: Page, changes: [string, string, Change][]): Promise<(() => number)[]> {
  const n = changes.map(() => 0);
  const which = (c: Rpc | null | undefined) =>
    changes.findIndex(([object, method]) => c?.params?.[1] === object && c.params[2] === method);
  await page.route('**/ubus', async (route) => {
    const asked = route.request().postDataJSON() as Rpc | Rpc[] | null;
    const calls = (Array.isArray(asked) ? asked : [asked]).filter((c): c is Rpc => which(c) >= 0);
    if (!calls.length) return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as Rpc | Rpc[];
    for (const r of Array.isArray(body) ? body : [body]) {
      const call = calls.find((c) => c.id === r.id);
      if (!call || r.result?.[0] !== 0) continue;
      const i = which(call);
      r.result = [0, changes[i]![2](call.params![3], r.result[1])];
      n[i]!++;
    }
    await route.fulfill({ response, json: body });
  });
  return n.map((_, i) => () => n[i]!);
}
