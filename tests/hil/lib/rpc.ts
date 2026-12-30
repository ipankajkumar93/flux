// The router's own web interface (POST /ubus) without the page: what a script on the network could send.
import { request, type APIRequestContext } from '@playwright/test';

const NONE = '0'.repeat(32);
export interface Rpc {
  /** ubus status (0 = done, 6 = not allowed) and the answer. A JSON-RPC error counts as its own code. */
  call(object: string, method: string, args?: object): Promise<{ code: number; data: Record<string, unknown> }>;
  end(): Promise<void>;
}
async function post(api: APIRequestContext, ip: string, sid: string, params: unknown[]) {
  const r = await api.post(`https://${ip}/ubus`, {
    data: { jsonrpc: '2.0', id: 1, method: 'call', params: [sid, ...params] },
    timeout: 60_000
  });
  const j = (await r.json()) as { result?: [number, Record<string, unknown>?]; error?: { code: number } };
  if (j.error) return { code: j.error.code, data: {} };
  if (!Array.isArray(j.result)) throw new Error(`no ubus answer from ${ip}`);
  return { code: j.result[0], data: j.result[1] ?? {} };
}
/** A session of the admin; `null` = without one. Ends with `end()`. */
export async function openRpc(ip: string, password: string | null = ''): Promise<Rpc> {
  const api = await request.newContext({ ignoreHTTPSErrors: true });
  let sid = NONE;
  if (password !== null) {
    const r = await post(api, ip, NONE, ['session', 'login', { username: 'root', password }]);
    if (typeof r.data.ubus_rpc_session !== 'string') throw new Error(`no session on ${ip} (code ${r.code})`);
    sid = r.data.ubus_rpc_session;
  }
  return {
    call: (object, method, args = {}) => post(api, ip, sid, [object, method, args]),
    end: async () => {
      if (sid !== NONE) await post(api, ip, sid, ['session', 'destroy', {}]);
      await api.dispose();
    }
  };
}
