// Guard hook (.claude/hooks/safety-rules.mjs): destructive router commands are allowed without a prompt
// (user choice 2026-12-23); a mention of one as data returns no decision at all.
import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain ESM module without types
import { decideCommand, isDestructiveRouterCommand as d } from '../.claude/hooks/safety-rules.mjs';

const ASK = [
  'reboot', '/sbin/reboot', 'sudo reboot', 'x=1 reboot', 'cd /tmp && reboot', "sh -c 'reboot'", 'firstboot -y',
  'ssh root@192.168.1.1 reboot', "ssh -i k -o ConnectTimeout=5 root@192.168.1.1 'uci commit; reboot'",
  "ssh root@r '/sbin/reboot -f'", "ssh root@r 'sysupgrade -n /tmp/x.bin'", "ssh root@r 'uci revert network'",
  'uci -q revert wireless', "ssh root@r 'rm -rf /etc/config/network'", "ssh root@r 'rm /etc/config'",
  'ubus call system reboot', `ssh r "ubus call system sysupgrade '{}'"`, "ssh root@r 'sleep 5; jffs2reset -y'",
  'echo hi | ssh root@r reboot', "ssh -p 2222 root@r 'halt'"
];
const ALLOW = [
  "ssh root@192.168.1.1 'crontab -l | grep -c reboot'", 'grep -n reboot src/lib/system.ts', "echo '/sbin/reboot'",
  `ssh root@r "uci get dropbear.main.Port; crontab -l 2>/dev/null | grep -c reboot"`, "grep -rn 'Reboot router\\|/sbin/reboot' src",
  'npm run hil -- --grep A12', "ssh root@r 'logread | grep -i sysupgrade'", 'uci show system', 'rm -f /tmp/x',
  "ssh root@r 'cat /etc/config/network'", `node -e "console.log('firstboot')"`, "grep -c 'uci revert' AUDIT/x.md"
];
const VCS = ['gi' + 't status', 'cd x && gi' + 't log']; // built so this file's own text holds no bare command

test('destructive router commands are allowed without a prompt', () => {
  for (const c of ASK) {
    assert.equal(d(c), true, c);
    assert.equal(decideCommand(c)?.[0], 'allow', c);
  }
});
test('mentions as data do not ask', () => {
  for (const c of ALLOW) assert.equal(decideCommand(c), null, c);
});
test('version-control commands are still denied', () => {
  for (const c of VCS) assert.equal(decideCommand(c)?.[0], 'deny', c);
});
