// Servers on this computer in front of the Gateway, for traffic that devices of the LAN send to the internet side, and a
// scan of every TCP port of the Gateway from there.
import { spawn, type ChildProcess } from 'node:child_process';
import { outside, run } from './laptop';
import { AP, GW, sh, trySh } from './router';
import { wanIp } from './outside';

const running: ChildProcess[] = [];

/** One server per port; each answers with its port number. */
export async function outsideServers(ports: number[]): Promise<void> {
  const at = outside().address;
  for (const p of ports) {
    if (p < 1025) throw new Error(`this computer lets in ports above 1024 only, not ${p}`);
    const answer = `HTTP/1.0 200 OK\\r\\nConnection: close\\r\\n\\r\\nport ${p}`;
    running.push(
      spawn('socat', [`TCP4-LISTEN:${p},bind=${at},fork,reuseaddr`, `SYSTEM:printf '${answer}'`], {
        stdio: 'ignore',
        detached: true
      })
    );
  }
  await new Promise((r) => setTimeout(r, 700));
  if (running.some((c) => c.exitCode !== null)) throw new Error('a server on this computer did not start');
}
export function stopOutsideServers(): void {
  for (const c of running.splice(0)) if (c.pid) run('kill', ['--', `-${c.pid}`]);
}

/**
 * A device of the LAN (an address of a test server on R2, or R2 itself) asks this computer through the Gateway.
 * True = the answer of that port came back.
 */
export function deviceReaches(from: string, port: number, fromPort = 0): boolean {
  const to = outside().address;
  const out = trySh(
    AP,
    `ip route replace ${to}/32 via ${GW} dev br-lan; curl -s -m 4 --interface ${from} ${fromPort ? `--local-port ${fromPort}` : ''} http://${to}:${port}/`,
    20_000
  );
  return out === `port ${port}`;
}
export const forgetOutsideRoute = (): void =>
  void trySh(AP, `ip route del ${outside().address}/32 via ${GW} dev br-lan 2>/dev/null; true`);

const SCAN = `import asyncio,json,sys
host,src=sys.argv[1],sys.argv[2]
async def one(p,sem,again=True):
    async with sem:
        try:
            r,w=await asyncio.wait_for(asyncio.open_connection(host,p,local_addr=(src,0)),3)
            w.close(); return ('open',p)
        except ConnectionRefusedError: return ('closed',p)
        except (asyncio.TimeoutError,OSError): pass
    return await one(p,sem,False) if again else ('silent',p)
async def main():
    sem=asyncio.Semaphore(250)
    res=await asyncio.gather(*(one(p,sem) for p in range(1,65536)))
    print(json.dumps({k:[p for s,p in res if s==k][:200] for k in ('open','silent')}|{'closed':sum(s=='closed' for s,_ in res)}))
asyncio.run(main())`;

export interface Scan {
  open: number[];
  /** Ports that never answered, the first 200. */
  silent: number[];
  closed: number;
}
/**
 * Every TCP port of the Gateway, asked from outside; over IPv6 with the link address, which needs no IPv6 line. The
 * SYN-flood limit (25 new connections a second) would drop most questions: this computer is left out of it, at runtime.
 */
export function scanGateway(ipv6 = false): Scan {
  const me = outside();
  let host = wanIp();
  let src = me.address;
  if (ipv6) {
    const link = (text: string) => /inet6 (fe80:[0-9a-f:]+)/.exec(text)?.[1] ?? '';
    const dev = sh(GW, "ip -4 route show default | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p' | head -1");
    host = `${link(sh(GW, `ip -6 addr show dev ${dev}`))}%${me.name}`;
    src = `${link(run('ip', ['-6', 'addr', 'show', 'dev', me.name]))}%${me.name}`;
    if (!host.startsWith('fe80') || !src.startsWith('fe80'))
      throw new Error('no IPv6 link address in front of the Gateway');
  }
  const mine = ipv6 ? `ip6 saddr ${src.split('%')[0]}` : `ip saddr ${src}`;
  sh(
    GW,
    `nft list chain inet fw4 syn_flood >/dev/null 2>&1 && nft insert rule inet fw4 syn_flood ${mine} return; true`
  );
  const out = run('python3', ['-c', SCAN, host, src], 900_000);
  if (!out) throw new Error('the scan did not finish');
  const scan = JSON.parse(out) as Scan;
  console.log(
    `scan of ${host}: open ${scan.open.join() || 'none'}, refused ${scan.closed}, silent ${scan.silent.length}`
  );
  return scan;
}
