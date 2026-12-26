// One screen refresh asks many helpers for data, and several of them need the same answer (port status,
// firewall, DHCP…). A client from `sharedReads()` sends each identical read once and gives every helper
// that same answer. Make a new one per refresh: it never expires, so an old one would serve old data.
import {
  UbusError,
  defaultUbusClient,
  isIdempotentRead,
  type BatchReq,
  type BatchResult,
  type CallOptions,
  type UbusClient
} from './ubus';

const keyOf = (object: string, method: string, params: Record<string, unknown> = {}): string =>
  `${object}\n${method}\n${JSON.stringify(params)}`;

/** `flux.clients get` only reads the neighbour and bridge tables; it is not retried by itself, but it can be shared. */
const shareable = (object: string, method: string): boolean =>
  isIdempotentRead(object, method) || (object === 'flux.clients' && method === 'get');

/** The router did not answer (as opposed to answering "no"): the next helper asks again itself. */
const noAnswer = (e: unknown): boolean => !(e instanceof UbusError) || e.code === -1 || e.code === 7;

export function sharedReads(client: UbusClient = defaultUbusClient): UbusClient {
  const answers = new Map<string, Promise<unknown>>();

  const remember = (key: string, answer: Promise<unknown>) => {
    answers.set(key, answer);
    // Whoever asked handles the failure; this copy must not surface as an unhandled rejection.
    answer.catch(() => {});
  };

  async function call<T = unknown>(
    object: string,
    method: string,
    params?: Record<string, unknown>,
    opts?: CallOptions
  ): Promise<T> {
    if (!shareable(object, method)) return client.call<T>(object, method, params, opts);
    const key = keyOf(object, method, params);
    const known = answers.get(key);
    if (known) {
      try {
        return (await known) as T;
      } catch (e) {
        if (!noAnswer(e)) throw e;
        if (answers.get(key) === known) answers.delete(key);
        return call<T>(object, method, params, opts);
      }
    }
    const answer = client.call<T>(object, method, params, opts);
    remember(key, answer);
    return answer;
  }

  async function callBatch(reqs: BatchReq[], timeoutMs?: number): Promise<BatchResult[]> {
    const known = reqs.map((r) =>
      shareable(r.object, r.method) ? answers.get(keyOf(r.object, r.method, r.params)) : undefined
    );
    const ask = reqs.filter((_, i) => !known[i]);
    const batch = ask.length ? client.callBatch(ask, timeoutMs) : Promise.resolve([]);
    ask.forEach((r, i) => {
      if (!shareable(r.object, r.method)) return;
      const one = batch.then((all) => {
        const res = all[i];
        if (!res?.ok) throw res?.error ?? new UbusError(-1, 'no reply');
        return res.data;
      });
      remember(keyOf(r.object, r.method, r.params), one);
    });
    const fresh = await batch;
    let next = 0;
    return Promise.all(
      known.map((k, i): Promise<BatchResult> => {
        if (!k) return Promise.resolve(fresh[next++] ?? { ok: false, error: new UbusError(-1, 'no reply') });
        const r = reqs[i]!; // known has one entry per request
        return call(r.object, r.method, r.params, timeoutMs === undefined ? {} : { timeoutMs }).then(
          (data): BatchResult => ({ ok: true, data }),
          (e: unknown): BatchResult => ({ ok: false, error: e instanceof UbusError ? e : new UbusError(-1, String(e)) })
        );
      })
    );
  }

  return { ...client, call, callBatch };
}
