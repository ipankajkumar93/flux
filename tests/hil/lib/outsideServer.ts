// Servers on this computer in front of the Gateway, for traffic that devices of the LAN send to the internet side, and a
// scan of every TCP port of the Gateway from there.
import { spawn, type ChildProcess } from 'node:child_process';
import { outside, run } from './laptop';
import { AP, GW, sh, trySh } from './router';
import { wanIp } from './outside';

const running: ChildProcess[] = [];

/** A process of its own: the tests wait for the routers in a way that would stop a server inside them too. */
const ANSWER = `import http.server,sys
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        b=('port '+sys.argv[2]).encode()
        self.send_response(200); self.send_header('Content-Length',str(len(b))); self.end_headers(); self.wfile.write(b)
http.server.ThreadingHTTPServer((sys.argv[1],int(sys.argv[2])),H).serve_forever()`;

/** One server per port; each answers with its port number. */
export async function outsideServers(ports: number[]): Promise<void> {
  const at = outside().address;
  for (const p of ports) {
    if (p < 1025) throw new Error(`this computer lets in ports above 1024 only, not ${p}`);
    running.push(
      spawn('python3', ['-I', '-c', ANSWER, at, String(p)], {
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

const SCAN = `import asyncio,json,socket,sys
host,src,control=sys.argv[1],sys.argv[2],int(sys.argv[3])
six=':' in host
def at(a,p): return (a.split('%')[0],p,0,socket.if_nametoindex(a.split('%')[1])) if six else (a,p)
async def one(p,sem,again=True):
    async with sem:
        s=socket.socket(socket.AF_INET6 if six else socket.AF_INET); s.setblocking(False)
        try:
            s.bind(at(src,0))
            await asyncio.wait_for(asyncio.get_running_loop().sock_connect(s,at(host,p)),2)
            return ('open',p)
        except ConnectionRefusedError: return ('closed',p)
        except (asyncio.TimeoutError,OSError): pass
        finally: s.close()
    return await one(p,sem,False) if again else ('silent',p)
async def main():
    sem=asyncio.Semaphore(800 if six else 250)
    few=await asyncio.gather(*(one(p,sem) for p in ([control] if control else range(60001,60051))))
    if all(s=='silent' for s,_ in few): sys.exit('no answer at all')
    res=await asyncio.gather(*(one(p,sem) for p in range(1,65536)))
    print(json.dumps({k:[p for s,p in res if s==k][:200] for k in ('open','silent')}|{k:sum(s==v for s,_ in res) for k,v in (('closed','closed'),('silentCount','silent'))}))
asyncio.run(main())`;

export interface Scan {
  open: number[];
  /** Ports that never answered, the first 200. */
  silent: number[];
  silentCount: number;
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
  // Over IPv6 the firewall's refusal never leaves a link address: one port is let through to the router itself, which
  // answers "closed", so that silence on the others means blocked and not unreachable.
  const control = ipv6 ? 60001 : 0;
  if (control) sh(GW, `nft insert rule inet fw4 input_wan ${mine} tcp dport ${control} accept`);
  const out = run('python3', ['-I', '-c', SCAN, host, src, String(control)], 1_500_000);
  if (control)
    sh(
      GW,
      `h=$(nft -a list chain inet fw4 input_wan | sed -n '/tcp dport ${control} accept/s/.*handle //p'); [ -z "$h" ] || nft delete rule inet fw4 input_wan handle $h`
    );
  if (!out) throw new Error(`the scan of ${host} did not finish, or nothing answered`);
  const scan = JSON.parse(out) as Scan;
  console.log(
    `scan of ${host}: open ${scan.open.join() || 'none'}, refused ${scan.closed}, silent ${scan.silentCount}`
  );
  return scan;
}
