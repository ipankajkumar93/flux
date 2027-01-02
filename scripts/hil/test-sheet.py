#!/usr/bin/env python3
# The hardware test sheet (npm run sheet). Source: tests/hil/matrix.yaml (one line per scenario, rules in its header).
#   test-sheet.py            writes tests/hil/TEST-SHEET.md and AUDIT/TEST-SHEET.xlsx
#   test-sheet.py --record [json...]  first takes router runs (default tests/hil/.results/last.json) into matrix.yaml:
#                            pass only when every case in cases.json is proven on every role of the row, else partial or fail
#   test-sheet.py --open     lists every case that is not proven yet, with its role
#   test-sheet.py --missing  lists controls of the UI that no row tests
#   test-sheet.py --unwritten lists rows without cases and cases without a test (not those named in tests/hil/unwritten.json)
#   test-sheet.py --new-ui   lists UI files with more controls than at the last crawl: run npm run sheet:ui
#   test-sheet.py --status   only brings the status in AUDIT/GEMINI-HANDOVER.md up to date (every session start does this)
#   test-sheet.py --ui       first joins the UI crawl of the demo (npm run sheet:ui) into ui-controls.json and ui-seen.json
import glob, json, os, re, subprocess, sys, time, zipfile
from collections import Counter, OrderedDict
from xml.sax.saxutils import escape

MATRIX, UI, MD, XLSX = 'tests/hil/matrix.yaml', 'tests/hil/ui-controls.json', 'tests/hil/TEST-SHEET.md', 'AUDIT/TEST-SHEET.xlsx'
CASES, PROOF = 'tests/hil/cases.json', 'tests/hil/proof.json'
UNWRITTEN, SEEN, HANDOVER = 'tests/hil/unwritten.json', 'tests/hil/ui-seen.json', 'AUDIT/GEMINI-HANDOVER.md'
FIELDS = ['id', 'stage', 'roles', 'kind', 'feature', 'ui', 'backend', 'functional', 'needs', 'spec', 'status', 'why', 'tested', 'on', 'retest', 'note']
SPLIT = re.compile(r'(?:^|, )(' + '|'.join(FIELDS) + r'): ')
ROLE = {'gateway': 'Gateway', 'adopted': 'Adopted AP', 'monitored': 'Monitored AP', 'standalone': 'Standalone'}


def parse(line):
    p = SPLIT.split(line.strip()[3:].rsplit('}', 1)[0].strip())
    return dict(zip(p[1::2], (x.strip() for x in p[2::2])))


def write(row):
    return '  - { ' + ', '.join(f'{k}: {row[k]}' for k in FIELDS if row.get(k)) + ' }'


def load():
    rows, area = OrderedDict(), ''
    for line in open(MATRIX):
        if line.startswith('  ## '):
            area = line[5:].strip()
        elif line.startswith('  - {'):
            r = parse(line)
            assert r['id'] not in rows, f"{r['id']} is there twice"
            rows[r['id']] = {**r, 'area': area}
    return rows


def installed_version():
    """The version on the routers (written by deploy.sh); package.json always says 0.1.0."""
    installed = 'AUDIT/hil-run/flux-version'
    return open(installed).read().strip() if os.path.exists(installed) else json.load(open('package.json'))['version']


def record(files):
    """Takes router runs, oldest first. A row passes only when every case of it (tests/hil/cases.json) was proven on every
    role it names; a case counts when a passing test called proof() for it (tests/hil/lib/proof.ts). A test that names a
    row and fails makes the row fail until that same test passes. Everything else that ran is `partial`."""
    rows, cases = load(), json.load(open(CASES))
    db = json.load(open(PROOF)) if os.path.exists(PROOF) else {}
    version = installed_version()
    touched = {}

    def walk(suite, day):
        for s in suite.get('specs', []):
            # A row for several roles has one id; its test on an access point is titled LOGIN-01-ADP or -MON.
            named = re.findall(r'[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*', s['title'])
            ids = [i for n in named for i in (n, re.sub('-(ADP|MON)$', '', n)) if i in rows]
            for t in s['tests']:
                if t['status'] == 'skipped':
                    continue
                name = f"{t['projectName']}: {s['title']}"
                proofs = {tuple(a['description'].split(' :: ')) for a in t.get('annotations', []) if a['type'] == 'proof'}
                for i in {*ids[:1], *(p[0] for p in proofs)} & rows.keys():
                    e = touched[i] = db.setdefault(i, {'proven': {}, 'failed': []})
                    e['failed'] = [x for x in e['failed'] if x != name] + ([] if s['ok'] else [name])
                    e['day'] = day
                if s['ok']:
                    for i, case, role in proofs:
                        if i in rows and case in cases.get(i, []):
                            db[i]['proven'].setdefault(case, {})[role] = f'{day} {version}'
        for c in suite.get('suites', []):
            walk(c, day)

    for f in files:
        res = json.load(open(f))
        for s in res['suites']:
            walk(s, res['stats']['startTime'][:10])
    judge(rows, cases, db, touched, version)


def judge(rows, cases, db, touched, version):
    """Writes proof.json and the status of the touched rows."""
    out = []
    for line in open(MATRIX):
        r = parse(line) if line.startswith('  - {') else None
        if r and r['id'] in touched:
            e = touched[r['id']]
            if e['failed']:
                r['status'] = 'fail'
            elif missing(r, cases, db):
                r['status'] = 'partial'
            else:
                r.update(status='pass', tested=e['day'], on=version)
                r.pop('retest', None)
            line = write(r) + '\n'
        out.append(line)
    json.dump(db, open(PROOF, 'w'), indent=1, sort_keys=True, ensure_ascii=False)
    open(MATRIX, 'w').writelines(out)
    now = load()
    print(', '.join(f"{i} {now[i]['status']}" for i in touched) or 'no known row in these runs')


def renamed(listing):
    """A failure ends when the same test passes; one whose test was renamed would stay for ever. Drops the failures whose
    title no test has any more; the row still needs every case proven. `listing`: playwright test --list --reporter=json."""
    base = lambda t: re.sub(r'-(ADP|MON)\b', '', t)
    titles = set()

    def walk(suite):
        titles.update(base(s['title']) for s in suite.get('specs', []))
        for c in suite.get('suites', []):
            walk(c)

    for s in json.load(open(listing))['suites']:
        walk(s)
    if not titles:
        sys.exit('no tests in the list: nothing changed')
    db, touched = json.load(open(PROOF)), {}
    for i, e in db.items():
        gone = [x for x in e['failed'] if base(x.split(': ', 1)[1]) not in titles]
        if gone:
            print(f'{i}: no such test any more: {gone}')
            e['failed'] = [x for x in e['failed'] if x not in gone]
            touched[i] = e
    judge(load(), json.load(open(CASES)), db, touched, installed_version())


def missing(row, cases, db):
    """What a row still lacks before it may pass, as [case, role]; a row without written cases always lacks them."""
    if not cases.get(row['id']):
        return [['cases not written yet', '']]
    done = db.get(row['id'], {}).get('proven', {})
    return [[c, r] for c in cases[row['id']] for r in row['roles'].split(' + ') if r not in done.get(c, {})]


def open_work(rows):
    cases, db = json.load(open(CASES)), json.load(open(PROOF)) if os.path.exists(PROOF) else {}
    for i, r in rows.items():
        for case, role in missing(r, cases, db):
            print(' | '.join(x for x in (i, role, case, r.get('needs') and 'needs: ' + r['needs']) if x))


def without_test(rows):
    """[row, case] for every case without a test file (drafts included) that has its text and the id of its row."""
    files = [open(f).read() for f in glob.glob('tests/hil/*.ts') + glob.glob('tests/hil/lib/*.ts')]
    cases = json.load(open(CASES))
    # The whole string, not a part of a longer one. A test adds -ADP, -MON or -AP to the id for the access point.
    quoted = lambda t: [q + x + q for q in '\'"`' for x in (t, t.replace("'", "\\'"))]
    ids = lambda i: [q + n + q for n in (i, re.sub('-(ADP|MON|AP)$', '', i)) for q in '\'"`']

    def has(i, c):
        return any(any(t in f for t in quoted(c)) and any(n in f for n in ids(i)) for f in files)

    return [[i, c] for i in rows for c in cases.get(i) or ['no cases written'] if not has(i, c)]


def excused():
    """{row: {case: why}}: '' = from before the rule and still to be written, else why the lab cannot test it."""
    return json.load(open(UNWRITTEN)) if os.path.exists(UNWRITTEN) else {}


def shrink(rows):
    """Takes cases out of the list as soon as they have a test. Nothing is ever added by itself."""
    old, left = excused(), without_test(rows)
    new = {i: k for i, v in old.items() if (k := {c: why for c, why in v.items() if [i, c] in left})}
    if new != old:
        json.dump(new, open(UNWRITTEN, 'w'), indent=1, ensure_ascii=False)


CONTROL = re.compile(r'<(?:button|input|select|textarea|summary|[A-Z]\w*(?:Select|Input|Switch|Toggle|Picker|Field|Button))\b')


def ui_files():
    return {f: n for f in sorted(glob.glob('src/**/*.svelte', recursive=True)) if (n := len(CONTROL.findall(open(f).read())))}


def current_round():
    """Step 1 or 4 of "Rounds" in the hand-over: what round.sh still has to run; None when no round is going on."""
    going = False
    for part in ('gw', 'adopted', 'gw-monitored', 'monitored'):
        col, start, files = part.split('-')[0], f'AUDIT/hil-run/round-{part}.start', f'AUDIT/hil-run/round-{part}.txt'
        if not (os.path.exists(start) and os.path.exists(files)):
            continue
        going, begun = True, os.path.getmtime(start)
        names = [l.split()[0] for l in open(files) if l.strip() and not l.startswith('#')]
        ran = lambda n: any(os.path.getmtime(f) > begun for f in glob.glob(f"AUDIT/hil-run/*-{col}-{re.sub('[^A-Za-z0-9]', '_', n[1:] if n[0] == '@' else 'f:' + n)}.json"))
        left = [n for n in names if not ran(n)]
        if left:
            return f'`AUDIT/hil-run/round.sh {part}`: {len(left)} of {len(names)} files left (next: {left[0]}). Only find and write down, see "To do now".'
    return 'every list begun so far has a result: go on with the next stage in "To do now".' if going else None


def gateway_round():
    """Where the Gateway round is: the next step as text, or '' when every file of its order has a result."""
    try:
        order = [l.split()[0] for l in open('AUDIT/hil-run/gw-order.txt') if l.strip()]
    except OSError:
        return ''
    left = [n for n in order if not glob.glob('AUDIT/hil-run/*-gw-f_' + re.sub('[^A-Za-z0-9]', '_', n) + '.json')]
    if not left:
        return ''
    runs = subprocess.run(['pgrep', '-f', r'hil-run/run\.sh'], capture_output=True).returncode == 0
    where = f'{len(order) - len(left)} of {len(order)} files have a result, next: `{left[0]}`'
    if runs:
        return (f'the Gateway round RUNS by itself ({where}). **Start no second run and kill nothing.** Meanwhile do the "To do now" list below; '
                'look at `AUDIT/hil-run/batch-gw1.log` for failures.')
    return (f'the Gateway round is NOT running ({where}). Read the end of `AUDIT/hil-run/batch-gw1.log`: when it says STOPPED, put that router right first. '
            'Then go on with `AUDIT/hil-run/resume-gw.sh` (it runs only what has no result yet).')


def handover(rows):
    """The status part of the handover, so that another agent can go on at any time."""
    if not os.path.exists(HANDOVER):
        return
    cases, db, known = json.load(open(CASES)), json.load(open(PROOF)) if os.path.exists(PROOF) else {}, excused()
    left = without_test(rows)
    cannot = [x for x in left if known.get(x[0], {}).get(x[1])]
    write_now = [x for x in left if x not in cannot]
    drafts = sorted(os.path.basename(f)[:-9] for f in glob.glob('tests/hil/*.draft.ts'))
    total, st = sum(map(len, cases.values())), Counter(map(state, rows.values()))
    todo = list(OrderedDict.fromkeys(i for i, _ in write_now))
    short = lambda ids, n=25: ', '.join(ids[:n]) + (f' and {len(ids) - n} more' if len(ids) > n else '')
    out = [f"Made by `npm run sheet` on {time.strftime('%Y-%m-%d %H:%M')}. Do not edit this part.", '',
           f"- **Rows:** {len(rows)}: " + ', '.join(f'{n} {k.lower()}' for k, n in st.most_common()) + '.',
           f'- **Cases:** {total}. With a test: {total - len(left)}. Still to write: {len(write_now)} (in {len(todo)} rows). The lab cannot test: {len(cannot)}.',
           f'- **Written but never taken into use:** {len(drafts)} draft files.', '', '| Round | Rows | Rows proven | Cases | Cases proven |', '|---|---|---|---|---|']
    for role in OrderedDict.fromkeys(r for x in rows.values() for r in x['roles'].split(' + ')):
        mine = [i for i, x in rows.items() if role in x['roles'].split(' + ') and x['status'] != 'n/a']
        done = {i: sum(role in db.get(i, {}).get('proven', {}).get(c, {}) for c in cases.get(i, [])) for i in mine}
        out.append(f"| {role} | {len(mine)} | {sum(bool(cases.get(i)) and done[i] == len(cases[i]) for i in mine)} | {sum(len(cases.get(i, [])) for i in mine)} | {sum(done.values())} |")
    failed = [i for i, r in rows.items() if state(r) == 'FAIL']
    out += ['', '**Next step:** ' + (current_round() or (f'write the missing tests, starting with {short(todo)}.' if todo else '') or gateway_round() or (f'take the drafts into use and run them: {short(drafts)}.' if drafts else 'run what is open: `npm run sheet -- --open`.'))]
    if failed:
        out.append(f'\n**Failed, to be fixed and run again:** {short(failed, 60)}.')
    faults = [f'- `{i}` {n[1]}' for i, r in rows.items() if (n := re.search(r'KNOWN FAULT (.+?)(?=\. |$)', r.get('note', '')))]
    if faults:
        out += ['', '**Known faults in Flux, to be fixed** (details: `AUDIT/HARDWARE_TEST_REPORT.md`; take the note out of the row when it is fixed):', *faults]
    # Read only now and replaced in one step: a router run may write the status while somebody edits the rest.
    head, rest = open(HANDOVER).read().split('<!-- status -->\n', 1)
    tail = rest.split('<!-- /status -->', 1)[1]
    with open(HANDOVER + '.tmp', 'w') as f:
        f.write(head + '<!-- status -->\n' + '\n'.join(out) + '\n<!-- /status -->' + tail)
    os.replace(HANDOVER + '.tmp', HANDOVER)


def clean(name):
    """Values of the demo are not part of a control's name."""
    name = re.sub(r'\b\d{1,3}(\.\d{1,3}){3}(/\d+)?|\b[0-9A-F]{2}(:[0-9A-F]{2}){5}|\b(garage-ap|loft-ap|office-beacon|upstairs-router|garage-router|study-router|flux-demo)\b', '…', name, flags=re.I)
    return re.sub(r'(\(\d+\)|(?<=[A-Za-z]) \d+)$', '', re.sub(r'(… ?)+', '…', name)).strip()


DATA = re.compile(r'^(button|checkbox|radio|field):(\d|[A-Z][a-z]{2} (\d|·)|LAN \d|WAN: |lan\d?$|eth\d|br-lan|phy\d|Home-|.*(DE:AD:BE|fd00:)|(Neighbor-5G|CafeWiFi|MeshNextDoor) )'
                  r'|:(System Temperature|Speed Live|Bridge: |Ethernet |Switch port: |Wireless Network: |All APs \d|Gateway \(\S+ \d)'
                  r'|(Allowed|Blocked|paused|Mbps|\d\d:\d\d) ?$(?<!:Blocked)| (HOME|WI-FI|NETWORK|INTERNET|TRAFFIC|SECURITY|VPN|STORAGE|SYSTEM|PLUGIN|ACTION)$|(garage-ap|loft-ap|office-beacon|upstairs-router|flux-demo|OpenWrt)[\d. ]*( Adopted AP.*| Monitored AP.*)?$|…$|:$')


def join_ui():
    """Every control once per place, with the roles that see it. Lists of devices, bars and ports count as data."""
    out = {}
    for f in sorted(os.listdir('tests/hil/.results/ui')):
        role = f.split('-', 1)[0]
        for path, controls in json.load(open('tests/hil/.results/ui/' + f)).items():
            path, _, dialog = re.sub(r' \[.*?\]$', '', path).partition(' >> ')
            parts = path.split('/')
            hub = HUBS.get(parts[0])
            if hub and len(parts) == 1:
                continue  # the hub's first tab is listed under its own address
            page = parts[1] if hub else parts[0]
            strip = {t for h in HUBS.values() for t in h.values()} if hub or dialog else set()
            for c in controls:
                if DATA.search(c) or clean(c.split(':', 1)[1]) in strip:
                    continue
                name = c.split(':', 1)[0] + ':' + clean(c.split(':', 1)[1])
                where = NAMES[page]
                out.setdefault(where, {}).setdefault(name, set()).add(role)
    data = {p: {c: [r for r in ROLE if r in roles] for c, roles in sorted(v.items())} for p, v in sorted(out.items())}
    old = json.load(open(UI)) if os.path.exists(UI) else {}
    new = [f'  {p} | {c}' for p, v in data.items() for c in v if c not in old.get(p, {})]
    json.dump(data, open(UI, 'w'), indent=1, ensure_ascii=False)
    print('UI:', sum(map(len, data.values())), 'controls on', len(data), 'pages')
    if new:
        print('New since the last time. Is there a row for each?', *new, sep='\n')


def nav():
    """Page names and hub tabs from the app's own menu."""
    code = "import{HUBS,nav}from'./src/lib/nav.ts';console.log(JSON.stringify([Object.fromEntries(Object.entries(HUBS).map(([k,h])=>[k,Object.fromEntries(h.tabs.map(t=>[t.id,t.label]))])),nav.flatMap(g=>g.items.map(i=>[i.id,i.label]))]))"
    hubs, items = json.loads(subprocess.check_output(['node', '--import', './scripts/ts-resolve.mjs', '--input-type=module', '-e', code]))
    return hubs, {**dict(items), **{k: v for h in hubs.values() for k, v in h.items()}}


def covering(page, control, rows, cmap, common):
    """Rows that test a control: tests/hil/coverage-map.json, {page: {regex: [row ids]}}; "*" holds what is the same everywhere."""
    ids = [i for pat, v in {**common, **cmap.get(page, {})}.items() if re.search(pat, control) for i in v]
    return list(OrderedDict.fromkeys(i for i in ids if i in rows))


def coverage(rows):
    """[page, control, kind, roles, row ids] for every control of the UI."""
    cmap, ui = json.load(open('tests/hil/coverage-map.json')), json.load(open(UI))
    return [(p, c.split(':', 1)[1], c.split(':', 1)[0], roles, covering(p, c, rows, cmap, cmap['*'])) for p, v in ui.items() for c, roles in v.items()]


def state(r):
    if r['status'] == 'pass':
        return 'Re-test' if r.get('retest') else 'Pass'
    return {'pending': 'Pending', 'partial': 'Partly', 'n/a': 'Not applicable'}.get(r['status'], 'FAIL')


COLS = [('Test', 'id'), ('State', state), ('Last tested', 'tested'), ('Flux', 'on'), ('Kind', 'kind'), ('Routers', 'roles'), ('What is tested', 'feature'),
        ('What to do', 'ui'), ('Must be true on the router', 'backend'), ('What you must see', 'functional'), ('Needs', 'needs'),
        ('Note', lambda r: '. '.join(x for x in (r.get('retest') and 'Re-test: ' + r['retest'], r.get('why'), r.get('note')) if x)), ('Script', 'spec')]


def cell(r, get):
    return (get(r) if callable(get) else r.get(get)) or ''


def markdown(rows):
    areas = list(OrderedDict.fromkeys(r['area'] for r in rows.values()))
    st = ['Pass', 'Partly', 'Re-test', 'Pending', 'FAIL', 'Not applicable']
    esc = lambda t: t.replace('|', '\\|').replace('<', '&lt;')
    out = ['# Hardware test sheet', '', 'Made by `npm run sheet` from `matrix.yaml`. Do not edit this file: edit `matrix.yaml` (its header explains every field).', '',
           '**Pass** = every case of the row was proven on every router role it names. **Partly** = it ran, but cases or roles are still open (`npm run sheet -- --open`). **Re-test** = it passed, but that part of Flux changed afterwards. **Last tested** = the last pass, also from before a reset. **~** before a date = about that day. **Needs** = missing in the lab, or can cut off a router (ask first).', '',
           '| Area | Tests | ' + ' | '.join(st) + ' |', '|---|---|' + '---|' * len(st)]
    for a in areas:
        c = Counter(state(r) for r in rows.values() if r['area'] == a)
        out.append(f"| [{a}](#{re.sub(r'[^a-z0-9 -]', '', a.lower()).replace(' ', '-')}) | {sum(c.values())} | " + ' | '.join(str(c[s] or '') for s in st) + ' |')
    c = Counter(state(r) for r in rows.values())
    out += [f'| **All** | **{len(rows)}** | ' + ' | '.join(f'**{c[s]}**' for s in st) + ' |', '']
    # The script column and the version stay in the spreadsheet: this table must fit a screen.
    cols = [x for x in COLS if x[0] not in ('Flux', 'Script')]
    for a in areas:
        out += [f'## {a}', '', '| ' + ' | '.join(n for n, _ in cols) + ' |', '|' + '---|' * len(cols)]
        out += ['| ' + ' | '.join(esc(cell(r, g)) for _, g in cols) + ' |' for r in rows.values() if r['area'] == a]
        out.append('')
    open(MD, 'w').write('\n'.join(out))


def case_states(row, cases, db, known):
    """[case, state, proven on, still open on, why] for every case of a row."""
    e, out = db.get(row['id'], {}), []
    for c in cases.get(row['id'], []):
        roles = row['roles'].split(' + ')
        done = [r for r in roles if r in e.get('proven', {}).get(c, {})]
        left = [r for r in roles if r not in done]
        cannot = known.get(row['id'], {}).get(c, '')
        if not left:
            out.append([c, 'Pass', ', '.join(done), '', ''])
        elif row['status'] == 'n/a':
            out.append([c, 'Not applicable', '', '', row.get('why', '')])
        elif cannot:
            out.append([c, 'Cannot test here', ', '.join(done), ', '.join(left), cannot])
        else:
            why = 'A test of this row failed: ' + '; '.join(x.split(': ', 1)[1] for x in e['failed']) if e.get('failed') else ''
            out.append([c, 'Partly' if done else 'Pending', ', '.join(done), ', '.join(left), why])
    return out


def excel(rows):
    """A plain .xlsx without extra packages, made to be read: Overview, one line per test, one line per case, then the details."""
    colour = {'Pass': 2, 'Partly': 3, 'Re-test': 3, 'Pending': 4, 'FAIL': 5, 'Cannot test here': 4, 'Not applicable': 4}
    ref = lambda c, r: chr(64 + c) + str(r)

    def value(v, at, s):
        if isinstance(v, tuple):  # a formula and its result now, so that a preview shows a number too
            return f'<c r="{at}" s="{s}"><f>{escape(v[0])}</f><v>{v[1]}</v></c>'
        if isinstance(v, int):
            return f'<c r="{at}" s="{s}"><v>{v}</v></c>'
        return f'<c r="{at}" s="{s}" t="inlineStr"><is><t xml:space="preserve">{escape(v)}</t></is></c>'

    def sheet(widths, lines, head=1, state_col=0, freeze=0):
        """`head`: the number of the header line; everything above it is a title."""
        left = f' xSplit="{freeze}"' if freeze else ''
        pane = 'bottomRight' if freeze else 'bottomLeft'
        x = ['<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0">'
             f'<pane{left} ySplit="{head}" topLeftCell="{ref(freeze + 1, head + 1)}" activePane="{pane}" state="frozen"/></sheetView></sheetViews><cols>']
        x += [f'<col min="{i}" max="{i}" width="{w}" customWidth="1"/>' for i, w in enumerate(widths, 1)] + ['</cols><sheetData>']
        for n, line in enumerate(lines, 1):
            style = lambda i, v: 1 if n == head else 6 if n < head else colour.get(v, 0) if i == state_col else 0
            x.append(f'<row r="{n}">' + ''.join(value(v, ref(i, n), style(i, v)) for i, v in enumerate(line, 1)) + '</row>')
        return ''.join(x) + f'</sheetData><autoFilter ref="A{head}:{ref(len(lines[head - 1]), len(lines))}"/><pageSetup orientation="landscape" fitToHeight="0"/></worksheet>'

    cases, db, known = json.load(open(CASES)), json.load(open(PROOF)) if os.path.exists(PROOF) else {}, excused()
    mark = {'Pass': '\u2713', 'Partly': '~', 'Cannot test here': '\u2715'}
    tests, single = [], []
    for i, r in rows.items():
        cs = case_states(r, cases, db, known)
        note = '. '.join(x for x in (r.get('retest') and 'Re-test: ' + r['retest'], r.get('needs') and 'Needs: ' + r['needs'], r.get('why'), r.get('note')) if x)
        tests.append([i, state(r), f"{sum(c[1] == 'Pass' for c in cs)} of {len(cs)}", r.get('feature', ''),
                      '\n'.join(f"{mark.get(c[1], chr(0x25cb))} {c[0]}" for c in cs), r.get('tested') or db.get(i, {}).get('day', ''), r['area'], r['roles'].replace(' + ', ', '), note])
        single += [[i, r.get('feature', ''), *c] for c in cs]

    areas = list(OrderedDict.fromkeys(r['area'] for r in rows.values()))
    st = ['Pass', 'Partly', 'Re-test', 'Pending', 'FAIL', 'Not applicable']
    count = lambda a, s: sum(r['area'] == a and state(r) == s for r in rows.values())
    top = [[f"Hardware test of Flux, {time.strftime('%Y-%m-%d %H:%M')}"],
           ['Made again after every group of tests: close and open the file for the newest state. Do not write into it, changes are lost.'],
           ['Pass: every case proven on every router it names. Partly: some cases or routers are still open. Pending: not proven yet. FAIL: a test failed.'],
           ['Marks in front of a case: \u2713 passed, ~ passed on some routers, \u25cb open, \u2715 cannot be tested with the equipment here.'],
           ['Area', 'Tests', *st]]
    first, last = len(top) + 1, len(top) + len(areas)
    body = [[a, (f"COUNTIF(Tests!$G:$G,$A{n})", sum(count(a, s) for s in st)),
             *[(f"COUNTIFS(Tests!$G:$G,$A{n},Tests!$B:$B,{ref(k, len(top))[0]}${len(top)})", count(a, s)) for k, s in enumerate(st, 3)]] for n, a in enumerate(areas, first)]
    total = lambda k, v: (f'SUM({ref(k, first)}:{ref(k, last)})', v)
    body.append(['All', total(2, len(rows)), *[total(k, sum(count(a, s) for a in areas)) for k, s in enumerate(st, 3)]])
    cst = ['Pass', 'Partly', 'Pending', 'Cannot test here', 'Not applicable']
    n = last + 3
    body += [[''], ['Test cases', 'Number'], *[[s, (f"COUNTIF('Test cases'!$D:$D,A{k})", sum(c[3] == s for c in single))] for k, s in enumerate(cst, n + 1)]]

    def joined(ids):
        states = [state(rows[i]) for i in ids]
        return next((s for s in ('FAIL', 'Partly', 'Re-test', 'Pending', 'Pass') if s in states), 'No test') if 'Pass' not in states or 'FAIL' in states else 'Pass'

    controls = [[p, c, kind, joined(ids), ', '.join(ids), ', '.join(ROLE[r] for r in roles)] for p, c, kind, roles, ids in coverage(rows)]
    details = [[r['area'], *[cell(r, g) for _, g in COLS]] for r in rows.values()]
    sheets = [('Overview', sheet([30, 11, 11, 11, 11, 11, 11, 16], top + body, head=len(top))),
              ('Tests', sheet([12, 12, 11, 44, 80, 13, 22, 24, 50], [['Test', 'Status', 'Cases passed', 'What is tested', 'Test cases', 'Last run', 'Area', 'Routers', 'Note'], *tests], state_col=2, freeze=1)),
              ('Test cases', sheet([12, 40, 70, 17, 24, 24, 56], [['Test', 'What is tested', 'Test case', 'Status', 'Passed on', 'Still open on', 'Why'], *single], state_col=4, freeze=1)),
              ('How each test works', sheet([20, 15, 12, 12, 8, 10, 20, 38, 42, 46, 46, 18, 34, 20], [['Area', *[n for n, _ in COLS]], *details], state_col=3)),
              ('Every control in the UI', sheet([26, 60, 12, 12, 50, 52], [['Page', 'Control', 'Type', 'Best result', 'Tests', 'Seen on'], *controls], state_col=4))]
    fill = lambda c: f'<fill><patternFill patternType="solid"><fgColor rgb="FF{c}"/></patternFill></fill>'
    xf = lambda f, i: f'<xf numFmtId="0" fontId="{f}" fillId="{i}" borderId="1" xfId="0" applyBorder="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
    styles = ('<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Arial"/></font></fonts>'
              '<fills count="7"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' + ''.join(map(fill, ['1F3A5F', 'CDEFD8', 'FFE9B8', 'E3E8EF', 'F8C9C9'])) + '</fills>'
              '<borders count="2"><border/><border><left/><right/><top/><bottom style="thin"><color rgb="FFC9D1DA"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="7">' + xf(0, 0) + xf(1, 2) + ''.join(xf(0, i) for i in (3, 4, 5, 6)) + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>')
    types = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
    rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    pkg = 'http://schemas.openxmlformats.org/package/2006/'
    n = range(1, len(sheets) + 1)
    os.makedirs('AUDIT', exist_ok=True)
    # Replaced in one step: it may be open or be opened while a router run writes it.
    with zipfile.ZipFile(XLSX + '.tmp', 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', f'<Types xmlns="{pkg}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="{types}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="{types}styles+xml"/>' + ''.join(f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="{types}worksheet+xml"/>' for i in n) + '</Types>')
        z.writestr('_rels/.rels', f'<Relationships xmlns="{pkg}relationships"><Relationship Id="r1" Type="{rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        z.writestr('xl/workbook.xml', f'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="{rel}"><sheets>' + ''.join(f'<sheet name="{s[0]}" sheetId="{i}" r:id="r{i}"/>' for i, s in enumerate(sheets, 1)) + '</sheets></workbook>')
        z.writestr('xl/_rels/workbook.xml.rels', f'<Relationships xmlns="{pkg}relationships">' + ''.join(f'<Relationship Id="r{i}" Type="{rel}/worksheet" Target="worksheets/sheet{i}.xml"/>' for i in n) + f'<Relationship Id="r{len(sheets) + 1}" Type="{rel}/styles" Target="styles.xml"/></Relationships>')
        z.writestr('xl/styles.xml', styles)
        for i, s in enumerate(sheets, 1):
            z.writestr(f'xl/worksheets/sheet{i}.xml', s[1])
    os.replace(XLSX + '.tmp', XLSX)


if '--record' in sys.argv:
    i = sys.argv.index('--record') + 1
    record([a for a in sys.argv[i:] if not a.startswith('--')] or ['tests/hil/.results/last.json'])
if '--renamed' in sys.argv:
    renamed(sys.argv[sys.argv.index('--renamed') + 1])
if '--ui' in sys.argv:
    HUBS, NAMES = nav()
    join_ui()
    json.dump(ui_files(), open(SEEN, 'w'), indent=1)
if '--next' in sys.argv:
    print(gateway_round())
    sys.exit()
ROWS = load()
if '--unwritten' in sys.argv:
    known = excused()
    print('\n'.join(f'{i} | {c}' for i, c in without_test(ROWS) if c not in known.get(i, {})))
    sys.exit()
if '--new-ui' in sys.argv:
    seen = json.load(open(SEEN))
    print('\n'.join(f'{f}: {n} controls, {seen.get(f, 0)} at the last crawl' for f, n in ui_files().items() if n > seen.get(f, 0)))
    sys.exit()
if '--status' in sys.argv:
    handover(ROWS)
    sys.exit()
if '--open' in sys.argv:
    open_work(ROWS)
    sys.exit()
if '--missing' in sys.argv:
    print('\n'.join(f'{p} | {k}:{c}' for p, c, k, _, ids in coverage(ROWS) if not ids))
    sys.exit()
shrink(ROWS)
markdown(ROWS)
excel(ROWS)
handover(ROWS)
print(len(ROWS), 'rows:', ', '.join(f'{v} {k.lower()}' for k, v in Counter(map(state, ROWS.values())).items()))
