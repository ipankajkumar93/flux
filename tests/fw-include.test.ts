// U-TD7bw: Flux fw4 include (`table inet flux`) + parental bandwidth limits migration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FLUX_FW_INCLUDE_PATH,
  FLUX_FW_INCLUDE_SECTION,
  hasFluxFwInclude,
  saveBandwidthLimit,
  removeBandwidthLimit
} from '../src/lib/bandwidth';
import { createMockRouter } from './helpers/mockRouter';
import { setVerifiedConfirmTiming } from '../src/lib/confirm';

const read = (p: string) => readFileSync(p, 'utf8');

test('hasFluxFwInclude accepts only an enabled fw4-compatible script include pointing to fw-include.sh', () => {
  assert.equal(hasFluxFwInclude({}), false);
  assert.equal(
    hasFluxFwInclude({
      [FLUX_FW_INCLUDE_SECTION]: {
        '.type': 'include',
        type: 'script',
        path: FLUX_FW_INCLUDE_PATH,
        fw4_compatible: '1',
        enabled: '1'
      }
    }),
    true
  );
  assert.equal(
    hasFluxFwInclude({
      [FLUX_FW_INCLUDE_SECTION]: {
        '.type': 'include',
        type: 'script',
        path: FLUX_FW_INCLUDE_PATH,
        fw4_compatible: '1',
        enabled: '0'
      }
    }),
    false
  );
  assert.equal(
    hasFluxFwInclude({
      [FLUX_FW_INCLUDE_SECTION]: {
        '.type': 'include',
        type: 'script',
        path: '/etc/other.sh',
        fw4_compatible: '1',
        enabled: '1'
      }
    }),
    false
  );
  assert.equal(
    hasFluxFwInclude({
      [FLUX_FW_INCLUDE_SECTION]: {
        '.type': 'include',
        type: 'script',
        path: FLUX_FW_INCLUDE_PATH,
        fw4_compatible: '0',
        enabled: '1'
      }
    }),
    false
  );
  assert.equal(
    hasFluxFwInclude({
      [FLUX_FW_INCLUDE_SECTION]: {
        '.type': 'include',
        type: 'nftables',
        path: FLUX_FW_INCLUDE_PATH,
        fw4_compatible: '1',
        enabled: '1'
      }
    }),
    false
  );
});

test('saveBandwidthLimit registers firewall.flux_fw, never writes legacy flux-bw.nft, and reloads fw4', async () => {
  const router = createMockRouter({
    uci: { flux: {}, firewall: {} }
  });
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 0, requiredOk: 1 });
  try {
    await saveBandwidthLimit({
      mac: 'aa:bb:cc:11:22:33',
      ip: '192.168.1.50',
      name: 'Console',
      enabled: true,
      downMbps: 20,
      upMbps: 5
    });
    const fileWrites = router.calls.filter((c) => c.object === 'file' && c.method === 'write');
    assert.equal(fileWrites.length, 0, 'must not write /etc/nftables.d/flux-bw.nft directly');

    const inc = router.uci.firewall?.[FLUX_FW_INCLUDE_SECTION];
    assert.equal(inc?.['.type'], 'include');
    assert.equal(inc?.type, 'script');
    assert.equal(inc?.path, FLUX_FW_INCLUDE_PATH);
    assert.equal(inc?.fw4_compatible, '1');

    const bw = router.uci.flux?.bw_aabbcc112233;
    assert.equal(bw?.['.type'], 'bw_limit');
    assert.equal(bw?.down_mbps, '20');
    assert.equal(bw?.up_mbps, '5');

    const fwReload = router.calls.find(
      (c) => c.object === 'file' && c.method === 'exec' && c.params?.command === '/etc/init.d/firewall'
    );
    assert.ok(fwReload, 'reloads firewall so fw4 runs fw-include.sh');

    await removeBandwidthLimit('AA:BB:CC:11:22:33');
    assert.equal(router.uci.flux?.bw_aabbcc112233, undefined);
  } finally {
    router.restore();
  }
});

test('fw-include.sh is safe for fw4 sourcing and ACL drops legacy flux-bw.nft grants', () => {
  const inc = read('openwrt/files/usr/share/flux/fw-include.sh');
  assert.doesNotMatch(inc, /^\s*exit\b/m, 'fw4 sources type=script includes; exit would abort fw4');
  assert.doesNotMatch(inc, /^\s*config\s+/m, 'fw4 forbids config() in script includes');
  assert.match(inc, /\/usr\/libexec\/flux\/fw-rules\.uc --apply/);

  const acl = read('openwrt/files/usr/share/rpcd/acl.d/flux.json');
  assert.doesNotMatch(acl, /\/etc\/nftables\.d\/flux-bw\.nft/);

  const defaults = read('openwrt/files/etc/uci-defaults/90-flux');
  assert.match(defaults, /firewall\.flux_fw=include/);
  assert.match(defaults, /rm -f \/etc\/nftables\.d\/flux-bw\.nft/);

  const mk = read('openwrt/Makefile');
  assert.match(mk, /fw-rules\.uc/);
  assert.match(mk, /fw-include\.sh/);
  assert.match(mk, /delete firewall\.flux_fw/);
  assert.match(mk, /nft delete table inet flux/);
});

test('fw-rules.uc uses 2-arg index() safe for OpenWrt ucode (no infinite loop on quoted values)', () => {
  const uc = read('openwrt/files/usr/libexec/flux/fw-rules.uc');
  assert.doesNotMatch(uc, /index\(\s*line\s*,\s*"'"\s*,/, 'ucode index() has no fromIndex 3rd argument');
  assert.match(uc, /index\(substr\(line, i \+ 1\), "'"\)/);
  assert.match(uc, /priority filter - 1;/);
});

test('bedtime windows are nft hour ranges, never single >= / < bounds (TZ conversion breaks those)', () => {
  // Verified with nft 1.1.6 --debug=netlink under TZ=IST-5:30: `meta hour >= "21:30"` compiles to
  // ">= 16:00 UTC" (blocks until 05:29 local), while the range compiles to 16:00-18:29:59 UTC and an
  // overnight half that crosses UTC midnight is inverted (`range neq`).
  const uc = read('openwrt/files/usr/libexec/flux/fw-rules.uc');
  assert.doesNotMatch(uc, /meta hour (>=|<|>|<=) /);
  assert.match(uc, /meta hour "\$\{from\}"-"\$\{toExclusiveEnd\}"/);
  assert.match(uc, /hourRangeExpr\(b\.from, '23:59:59'\)/);
  assert.match(uc, /if \(b\.to != '00:00'\)/, 'a window ending at midnight has no morning half');
  assert.match(uc, /sprintf\('%02d:%02d:%02d'/);
});

test('expired pauses are not rendered once the router clock is believable', () => {
  const uc = read('openwrt/files/usr/libexec/flux/fw-rules.uc');
  assert.match(uc, /if \(until > 0 && time\(\) >= 1704067200 && until <= time\(\)\) continue;/);
});

test('DST: fw-rules records the compile-time UTC offset; tz-watch rebuilds only when it changed', () => {
  const uc = read('openwrt/files/usr/libexec/flux/fw-rules.uc');
  assert.match(uc, /return timegm\(localtime\(t\)\) - t;/);
  assert.match(uc, /if \(usesLocalHours\) writefile\(TZ_STATE, `\$\{utcOffset\(\)\}\\n`\);\nelse unlink\(TZ_STATE\);/);
  const w = read('openwrt/files/usr/libexec/flux/tz-watch');
  assert.match(w, /\[ -f "\$STATE" \] \|\| exit 0/, 'nothing to do without bedtime rules');
  assert.match(w, /\[ "\$now" = "\$\(cat "\$STATE" 2>\/dev\/null\)" \] && exit 0/);
  assert.match(w, /hwclock -u --systz/, 'kernel timezone for meta day, as /etc/init.d/system does');
  assert.match(w, /\/usr\/libexec\/flux\/fw-rules\.uc --apply/);
  assert.doesNotMatch(w, /firewall (reload|restart)/, 'touches only Flux table');
  const mk = read('openwrt/Makefile');
  assert.match(mk, /files\/usr\/libexec\/flux\/tz-watch \$\(1\)\/usr\/libexec\/flux\/tz-watch/);
  assert.match(mk, /# flux-tzwatch\\\|# flux-usage\\\|# flux-autochan'/, 'postrm strips the cron line');
});
