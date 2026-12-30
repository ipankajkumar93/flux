// Wired test devices that Flux sees as connected: a lease, a neighbour and a bridge entry. Only in the router's memory.
import { expect } from '@playwright/test';
import { sh, shIn } from './router';

export interface WiredDevice {
  mac: string;
  ip: string;
  name: string;
}

const MAC = /^02:48:(49|4d):[0-9a-f:]*$/;

/** ucode: finds the port of a device that is really plugged in, then adds or removes the bridge entries. */
const script = (add: boolean) => `
let fs = require('fs'), rtnl = require('rtnl'), c = rtnl.const;
let todo = json(fs.stdin.read('all'));
let dump = () => rtnl.request(c.RTM_GETNEIGH, c.NLM_F_DUMP | c.NLM_F_REQUEST, { family: c.AF_BRIDGE }) || [];
if (${add}) {
	let port = null;
	for (let f in dump()) if (match(f.dev || '', /^(lan|eth)/) && f.master && !(f.state & c.NUD_PERMANENT)) port ??= f.dev;
	let leases = fs.open('/tmp/dhcp.leases', 'a');
	for (let d in todo) {
		leases.write(sprintf('%d %s %s %s *\\n', time() + 3600, d.mac, d.ip, d.name));
		rtnl.request(c.RTM_NEWNEIGH, c.NLM_F_CREATE | c.NLM_F_REPLACE, { family: c.AF_BRIDGE, dev: port, lladdr: d.mac, state: c.NUD_NOARP, flags: c.NTF_MASTER });
		system(['ip', 'neigh', 'replace', d.ip, 'lladdr', d.mac, 'dev', 'br-lan', 'nud', 'reachable']);
	}
	leases.close();
} else {
	let seen = {};
	for (let f in dump()) {
		let mac = lc(f.lladdr || '');
		if (index(mac, todo) != 0 || seen[mac]) continue;
		seen[mac] = true;
		rtnl.request(c.RTM_DELNEIGH, 0, { family: c.AF_BRIDGE, dev: f.dev, lladdr: mac, flags: c.NTF_MASTER });
	}
	for (let n in rtnl.request(c.RTM_GETNEIGH, c.NLM_F_DUMP | c.NLM_F_REQUEST, { family: c.AF_INET }) || [])
		if (index(lc(n.lladdr || ''), todo) == 0) system(['ip', 'neigh', 'del', n.dst, 'dev', n.dev]);
}`;

function run(ip: string, add: boolean, data: unknown) {
  sh(ip, `cat > /tmp/hilwired.uc <<'HILEOF'\n${script(add)}\nHILEOF`);
  shIn(ip, 'ucode /tmp/hilwired.uc; r=$?; rm -f /tmp/hilwired.uc; exit $r', JSON.stringify(data));
}

export function addWired(ip: string, list: WiredDevice[]): void {
  for (const d of list) if (!MAC.test(d.mac)) throw new Error(`no test MAC: ${d.mac}`);
  run(ip, true, list);
}

/** Takes every test device whose MAC starts with `prefix` away again. */
export function dropWired(ip: string, prefix: string): void {
  if (!MAC.test(prefix)) throw new Error(`no test MAC: ${prefix}`);
  run(ip, false, prefix);
  // In place: a replaced file would be lost to dnsmasq.
  sh(
    ip,
    `awk 'index($2, "${prefix}") != 1' /tmp/dhcp.leases > /tmp/hil.leases && cat /tmp/hil.leases > /tmp/dhcp.leases; rm -f /tmp/hil.leases`
  );
  expect(sh(ip, `grep -c '${prefix}' /tmp/dhcp.leases; true`), 'test devices gone').toBe('0');
}
