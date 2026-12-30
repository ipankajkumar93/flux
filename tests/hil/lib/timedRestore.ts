// A way back without a person: the router itself puts the saved files back after a while, unless the test calls it off.
// Longer than Flux's own countdown (120 s), so that it only acts when that did not.
import { sh, trySh } from './router';

const DIR = '/tmp/hil-timed';
/** What makes the running services follow each file again. */
const RELOAD: Record<string, string> = {
  '/etc/config/firewall': 'fw4 -q reload',
  '/etc/config/dropbear': '/etc/init.d/dropbear restart',
  '/etc/dropbear/authorized_keys': 'chmod 600 /etc/dropbear/authorized_keys',
  '/etc/shadow': 'chmod 600 /etc/shadow',
  '/etc/config/uhttpd': '/etc/init.d/uhttpd restart',
  '/etc/config/network': '/etc/init.d/network reload'
};

export function armWayBack(ip: string, files: string[], seconds: number): void {
  const name = (f: string) => f.replace(/\//g, '_');
  const put = files
    .map(
      (f) =>
        `[ -s ${DIR}/${name(f)} ] && ! cmp -s ${DIR}/${name(f)} ${f} && cat ${DIR}/${name(f)} > ${f} && ${RELOAD[f] ?? 'true'}`
    )
    .join('\n');
  sh(
    ip,
    `rm -rf ${DIR}; mkdir -p ${DIR}; chmod 700 ${DIR}
${files.map((f) => `if [ -e ${f} ]; then cp -p ${f} ${DIR}/${name(f)}; fi`).join('\n')}
cat > ${DIR}/run <<'X'
#!/bin/sh
me=$$; echo $me > ${DIR}/pid
sleep ${seconds}
[ "$(cat ${DIR}/pid 2>/dev/null)" = "$me" ] || exit 0
logger -t hil "way back: putting the saved files back"
${put}
rm -rf ${DIR}
X
sh ${DIR}/run >/dev/null 2>&1 </dev/null &
sleep 1; [ -s ${DIR}/pid ] || exit 1`
  );
}
/** Calls it off; true = it had not acted. */
export const callOffWayBack = (ip: string): boolean =>
  trySh(ip, `[ -e ${DIR}/pid ] && echo there; rm -rf ${DIR}; true`) === 'there';
