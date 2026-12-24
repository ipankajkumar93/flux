#!/usr/bin/env python3
# Phase 7: turn tests/hil/.results/inventory-<ip>.json (tools/inventory.hil.ts) into the per-screen
# control list used to build the HIL matrix. Usage: python3 -I scripts/hil/inventory-report.py <ip>
import json, re, sys
ip = sys.argv[1] if len(sys.argv) > 1 else '192.168.1.1'
inv = json.load(open(f'tests/hil/.results/inventory-{ip}.json'))
tabnames = {p for s in inv for p in s['path'].split(' > ')[1:]}
NAV = re.compile(r'^(Refresh|Help|Show|Hide|Cancel|Close|Copy|Back|← ?Beacons|Open .*|.*↗|Where to verify.*|Expand|Collapse|Details|More|Next|Previous)$', re.I)
def norm(n):
    n = re.sub(r'^[^A-Za-z]+', '', n)
    return re.sub(r'(192\.168\.\d+\.\d+|[0-9A-F]{2}(:[0-9A-F]{2}){5}|hiltest\.lan|Allow-[\w-]+|FluxHIL-\w+)', '<x>', n, flags=re.I)
leaf = {}
for s in inv:
    parts = s['path'].split(' > ')
    key = ' > '.join(parts[1:]) if len(parts) > 1 else parts[0]
    ctl = set()
    for a in s['actions']:
        kind, name = a.split(':', 1)
        if kind in ('button', 'link') and (name in tabnames or NAV.match(name)): continue
        ctl.add(f'{kind}:{norm(name)}')
    leaf[key] = leaf.get(key, set()) | ctl
named = {k: v for k, v in leaf.items() if not k.startswith('#')}
out = open(f'tests/hil/.results/inventory-controls-{ip}.txt', 'w')
for k in sorted(named):
    out.write(f'## {k} ({len(named[k])})\n' + ''.join(f'  {c}\n' for c in sorted(named[k])))
print('screens:', len(named), 'controls:', sum(len(v) for v in named.values()))
print(', '.join(f'{k} {len(v)}' for k, v in sorted(named.items(), key=lambda kv: -len(kv[1]))))
