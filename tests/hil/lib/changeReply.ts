// Changes what the router answers to one ubus call, on its way to the page. For states of a router that the lab cannot
// have (a scan that finds nothing, three radios). The page's code is the real one, only the data is made up.
import type { Page } from '@playwright/test';

interface Rpc {
  id: number;
  params?: [string, string, string, Record<string, unknown>];
  result?: [number, unknown?];
}

/** `change` gets the arguments and the real answer and returns the one the page sees. Returns the number of changed answers. */
export async function changeReply(
  page: Page,
  object: string,
  method: string,
  change: (args: Record<string, unknown>, data: unknown) => unknown
): Promise<() => number> {
  let n = 0;
  await page.route('**/ubus', async (route) => {
    const asked = route.request().postDataJSON() as Rpc | Rpc[] | null;
    const calls = (Array.isArray(asked) ? asked : [asked]).filter(
      (c): c is Rpc => c?.params?.[1] === object && c.params[2] === method
    );
    if (!calls.length) return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as Rpc | Rpc[];
    for (const r of Array.isArray(body) ? body : [body]) {
      const call = calls.find((c) => c.id === r.id);
      if (!call || r.result?.[0] !== 0) continue;
      r.result = [0, change(call.params![3], r.result[1])];
      n++;
    }
    await route.fulfill({ response, json: body });
  });
  return () => n;
}
