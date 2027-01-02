#!/usr/bin/env python3
"""round-lists.py [state...]   writes AUDIT/hil-run/round-<list>.txt for AUDIT/hil-run/round.sh: per test file only the tests that are still needed.

Takes the rows of the sheet in the given states (default: pending partial) and, per router role, the cases nobody has proven yet. A line is
"<file> <row> <row>..." (only the tests whose title names one of those rows) or "<file>" (all of it: its tests build on each other, or all are needed).
Tests that can cut off or erase a router, and the joining and leaving tests of modes.sh, are not in it; what is left out is listed at the end."""
import collections, json, os, re, subprocess, sys

# The functions of test-sheet.py without the work at its end (its name cannot be imported, and importing would write the sheet).
SHEET = {'__name__': 'sheet'}
os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), '../..'))
exec(compile(open('scripts/hil/test-sheet.py').read().split("\nif '--record' in sys.argv:")[0], 'test-sheet.py', 'exec'), SHEET)
RISKY = re.compile(r'@(risky|rescue|powercut|powerkeep|wdfs)\b')
# Run by modes.sh, or not in a round at all (they need a person, a firmware image, or restart the Gateway).
MODES = {'s3-leave', 's3-leave-ap', 's3-erase', 's3-gw-leave', 's1-adopt', 'j-joincode', 's2-pairing', 'w-wizard-fresh', 'w-wizard-more', 's0-standalone'}
LATER = {'s0-gw-last', 's0-firmware-bad', 's2-phone-walk', 's2-distance', 's0-wifi-dfs'}
# They move the LAN address or switch the mode of R2: at the end of their list.
LAST = ['m4-mode-switch', 's0-lan-ip']
# list, HIL_COLUMN, the roles whose missing proofs it can bring
LISTS = [('gw', '', {'Gateway', 'Standalone', 'Adopted AP'}), ('adopted', 'adopted', {'Adopted AP'}),
         ('gw-monitored', '', {'Gateway', 'Monitored AP'}), ('monitored', 'monitored', {'Monitored AP'})]
SUFFIX = {'adopted': '-ADP', 'monitored': '-MON'}
# From the Gateway's pages, but only provable while R2 is a Monitored AP.
WITH_MONITORED = {'m2-beacon-own', 's0-pkg-sqm', 'm2-monitored-mesh', 'm2-monitored-opmode', 'm4-mode-switch', 'm-monitored'}


def tests(column):
    env = {k: v for k, v in os.environ.items() if k != 'HIL_COLUMN'} | ({'HIL_COLUMN': column} if column else {})
    out = subprocess.run(['npx', 'playwright', 'test', '-c', 'playwright.hil.config.ts', '--list', '--reporter=json'], env=env, capture_output=True, text=True).stdout
    found = collections.defaultdict(dict)

    def walk(s):
        for x in s.get('specs', []):
            found[os.path.basename(x['file'])[:-7]][x['title']] = x['line']
        for c in s.get('suites', []):
            walk(c)
    for s in json.loads(out)['suites']:
        walk(s)
    return found


def body(source, line):
    """The text of the test that begins at this line."""
    rest = '\n'.join(source.split('\n')[line - 1:])
    end = re.search(r'^(?:  )?\}\);?$', rest, re.M)
    return rest[:end.end()] if end else rest


def main(states):
    rows, cases = SHEET['load'](), json.load(open(SHEET['CASES']))
    db = json.load(open(SHEET['PROOF'])) if os.path.exists(SHEET['PROOF']) else {}
    want = {i: r for i, r in rows.items() if (('retest' if r['status'] == 'pass' and r.get('retest') else r['status']) in states)}
    covered = collections.defaultdict(set)
    seen = {}
    for name, column, roles in LISTS:
        seen.setdefault(column, tests(column))
        plan = {}
        for file, titles in seen[column].items():
            if not os.path.exists(f'tests/hil/{file}.hil.ts'):  # a helper in a folder below
                continue
            src = open(f'tests/hil/{file}.hil.ts').read()
            if name != 'gw-monitored' and file in WITH_MONITORED or name == 'gw-monitored' and file not in WITH_MONITORED and 'onitor' not in src and 'proofBoth' not in src:
                continue
            if not column and file.startswith('s2-adopted-') and file != 's2-adopted-more':  # the pages of R2 itself
                continue
            need, rest = set(), 0
            for title, line in titles.items():
                named = re.findall(r'[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*', title)
                text, hit = body(src, line), False
                for i, r in want.items():
                    base, mine = re.sub('-(ADP|MON)$', '', i), set(r['roles'].split(' + ')) & roles
                    if name == 'gw-monitored' and file not in WITH_MONITORED:
                        mine &= {'Monitored AP'}
                    # On an access point the title carries its role: LOGIN-01-ADP. WZ6a is a part of WZ6.
                    # A test without a role in its title is for the Gateway's pages and skips itself there, except those written for access points.
                    ids = {i} if not column or file.startswith('s2-adopted-') and file != 's2-adopted-more' or file == 'w-wizard' or column == 'monitored' and "test.skip(COLUMN === 'adopted'" in src else set()
                    titled = (ids | ({base + SUFFIX[column]} if column else set())) & set(named) or not column and any(n[:-1] == i and n[-1].islower() for n in named)
                    if file == 'w-wizard':  # round.sh points it at R2 for the two lists of an access point
                        titled = ({'WZ-PW', 'WZ-ADOPTED' if column == 'adopted' else 'WZ-MON'} if column else {'WZ-PW', 'WZ1', 'WZ2', 'WZ3', 'WZ4'}) & {i, base} & set(named)
                    if not column and re.search(rf"rowId\('{re.escape(base)}'\)", src):
                        mine &= {'Gateway', 'Standalone'}
                        if i != base:
                            continue
                    if not mine or not (titled or not column and re.search(rf"'{re.escape(i)}'", text)):
                        continue
                    proven = db.get(i, {}).get('proven', {})
                    open_cases = {c for c in cases.get(i, []) if mine - proven.get(c, {}).keys()}
                    here = {c for c in cases.get(i, []) if c in text or c.replace("'", "\\'") in text}
                    if not open_cases or here and not here & open_cases:
                        continue
                    if RISKY.search(title):
                        covered[i].add('risky')
                    elif file in MODES or file in LATER or file.startswith('x-'):
                        covered[i].add('modes' if file in MODES else 'later')
                    else:
                        covered[i].add(name)
                        hit = True
                if hit:
                    known = [n for n in named if {n, re.sub('-(ADP|MON)$', '', n), n[:-1]} & rows.keys()]
                    need.add(known[0] if known else None)
                elif not RISKY.search(title):
                    rest += 1
            if need:
                plan[file] = [] if None in need or not rest or "mode: 'serial'" in src else sorted(need)
        order = sorted(plan, key=lambda f: (LAST.index(f) if f in LAST else -1, f))
        if name == 'gw':  # nothing installed has been used yet: what was changed last comes first
            first = ['s0-vpn-client', 's0-pbr-ways', 's0-wan-pppoe', 's0-ddns-more', 's0-dual-wan', 's0-shell-rest']
            order = [f for f in first if f in plan] + [f for f in order if f not in first]
        order = ['@m2' if f == 'm-monitored' else f for f in order]  # M1 and M3 join and leave: modes.sh
        plan['@m2'] = []
        with open(f'AUDIT/hil-run/round-{name}.txt', 'w') as out:
            out.write(f'# Made by scripts/hil/round-lists.py {" ".join(states)}. <file> [<rows whose tests run>]\n' + ''.join(' '.join([f, *plan[f]]) + '\n' for f in order))
        print(f'{name}: {len(order)} files, {sum(not plan[f] for f in order)} of them whole')
    count = collections.Counter('+'.join(sorted(covered[i])) or 'NOT IN ANY LIST' for i in want)
    print(f'{len(want)} rows:', dict(count))
    import glob
    drafts = {os.path.basename(f)[:-9]: open(f).read() for f in glob.glob('tests/hil/x-*.draft.ts')}
    for i, r in want.items():
        if not covered[i]:
            by = [n for n, t in drafts.items() if re.search(rf"(?<![\w-]){re.escape(re.sub('-(ADP|MON)$', '', i))}(?![\w-])", t)]
            print('  draft ' + ' '.join(by) if by else '  none', end='')
            print(f"  not in any list: {i} ({r['roles']}, {r['status']}) needs: {r.get('needs', '-')[:110]} spec: {r.get('spec', '-')}")


main(sys.argv[1:] or ['pending', 'partial'])
