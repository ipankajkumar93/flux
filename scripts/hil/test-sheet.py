#!/usr/bin/env python3
# The hardware test sheet (npm run sheet). Source: tests/hil/matrix.yaml (one line per scenario, rules in its header).
#   test-sheet.py            writes tests/hil/TEST-SHEET.md and AUDIT/TEST-SHEET.xlsx
#   test-sheet.py --record   first takes the results of the last router run (tests/hil/.results/last.json) into matrix.yaml:
#                            a pass sets status, day and Flux version and clears `retest`; a failure sets fail
#   test-sheet.py --missing  lists controls of the UI that no row tests
#   test-sheet.py --ui       first joins the UI crawl of the demo (npm run sheet:ui) into tests/hil/ui-controls.json
import json, os, re, subprocess, sys, zipfile
from collections import Counter, OrderedDict
from xml.sax.saxutils import escape

MATRIX, UI, MD, XLSX = 'tests/hil/matrix.yaml', 'tests/hil/ui-controls.json', 'tests/hil/TEST-SHEET.md', 'AUDIT/TEST-SHEET.xlsx'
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


def record():
    """Row ids are the first known id in a spec's title (tests/hil/lib/dut.ts rowId adds the role)."""
    rows, res = load(), json.load(open('tests/hil/.results/last.json'))
    day, version = res['stats']['startTime'][:10], json.load(open('package.json'))['version']
    seen = {}

    def walk(suite):
        for s in suite.get('specs', []):
            ids = [i for i in re.findall(r'[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*', s['title']) if i in rows]
            states = {t['status'] for t in s['tests']}
            if ids and states != {'skipped'}:
                seen[ids[0]] = seen.get(ids[0], True) and s['ok']
        for c in suite.get('suites', []):
            walk(c)

    for s in res['suites']:
        walk(s)
    out = []
    for line in open(MATRIX):
        r = parse(line) if line.startswith('  - {') else None
        if r and r['id'] in seen:
            if seen[r['id']]:
                r.update(status='pass', tested=day, on=version)
                r.pop('retest', None)
            else:
                r['status'] = 'fail'
            line = write(r) + '\n'
        out.append(line)
    open(MATRIX, 'w').writelines(out)
    print(f'{day}, Flux {version}:', ', '.join(f"{i} {'pass' if ok else 'FAIL'}" for i, ok in seen.items()) or 'no known row in the last run')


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
    return {'pending': 'Pending', 'n/a': 'Not applicable'}.get(r['status'], 'FAIL')


COLS = [('Test', 'id'), ('State', state), ('Last tested', 'tested'), ('Flux', 'on'), ('Kind', 'kind'), ('Routers', 'roles'), ('What is tested', 'feature'),
        ('What to do', 'ui'), ('Must be true on the router', 'backend'), ('What you must see', 'functional'), ('Needs', 'needs'),
        ('Note', lambda r: '. '.join(x for x in (r.get('retest') and 'Re-test: ' + r['retest'], r.get('why'), r.get('note')) if x)), ('Script', 'spec')]


def cell(r, get):
    return (get(r) if callable(get) else r.get(get)) or ''


def markdown(rows):
    areas = list(OrderedDict.fromkeys(r['area'] for r in rows.values()))
    st = ['Pass', 'Re-test', 'Pending', 'FAIL', 'Not applicable']
    esc = lambda t: t.replace('|', '\\|').replace('<', '&lt;')
    out = ['# Hardware test sheet', '', 'Made by `npm run sheet` from `matrix.yaml`. Do not edit this file: edit `matrix.yaml` (its header explains every field).', '',
           '**Re-test** = it passed, but that part of Flux changed afterwards. **Last tested** = the last pass, also from before a reset. **~** before a date = about that day. **Needs** = missing in the lab, or can cut off a router (ask first).', '',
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


def excel(rows):
    """A plain .xlsx without extra packages: header, filter, frozen first row, wrapped text, one colour per state."""
    style = {'Pass': 2, 'Re-test': 3, 'Pending': 4, 'FAIL': 5}
    ref = lambda c, r: (chr(64 + c) if c <= 26 else 'A' + chr(38 + c)) + str(r)

    def sheet(head, widths, data, state_col=None):
        x = ['<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>']
        x += [f'<col min="{i}" max="{i}" width="{w}" customWidth="1"/>' for i, w in enumerate(widths, 1)] + ['</cols><sheetData>']
        for n, line in enumerate([head, *data], 1):
            x.append(f'<row r="{n}">')
            for i, v in enumerate(line, 1):
                s = 1 if n == 1 else style.get(v, 0) if i == state_col else 0
                num = f'<c r="{ref(i, n)}" s="{s}"><v>{v}</v></c>' if isinstance(v, int) else f'<c r="{ref(i, n)}" s="{s}" t="inlineStr"><is><t xml:space="preserve">{escape(v)}</t></is></c>'
                x.append(num)
            x.append('</row>')
        return ''.join(x) + f'</sheetData><autoFilter ref="A1:{ref(len(head), len(data) + 1)}"/></worksheet>'

    areas = list(OrderedDict.fromkeys(r['area'] for r in rows.values()))
    st = ['Pass', 'Re-test', 'Pending', 'FAIL', 'Not applicable']
    summary = [[a, len([1 for r in rows.values() if r['area'] == a]), *[len([1 for r in rows.values() if r['area'] == a and state(r) == s]) for s in st]] for a in areas]
    def joined(ids):
        states = [state(rows[i]) for i in ids]
        return next((s for s in ('FAIL', 'Re-test', 'Pending', 'Pass') if s in states), 'No test') if 'Pass' not in states or 'FAIL' in states else 'Pass'

    controls = [[p, c, kind, joined(ids), ', '.join(ids), ', '.join(ROLE[r] for r in roles)] for p, c, kind, roles, ids in coverage(rows)]
    sheets = [('Tests', sheet(['Area', *[n for n, _ in COLS]], [20, 15, 12, 12, 8, 10, 20, 38, 42, 46, 46, 18, 34, 20], [[r['area'], *[cell(r, g) for _, g in COLS]] for r in rows.values()], 3)),
              ('Summary', sheet(['Area', 'Tests', *st], [26, 8, 8, 9, 8, 8, 14], summary)),
              ('Every control in the UI', sheet(['Page', 'Control', 'Type', 'Best result', 'Tests', 'Seen on'], [26, 60, 12, 10, 50, 52], controls, 4))]
    fill = lambda c: f'<fill><patternFill patternType="solid"><fgColor rgb="FF{c}"/></patternFill></fill>'
    xf = lambda f, i: f'<xf numFmtId="0" fontId="{f}" fillId="{i}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
    styles = ('<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>'
              '<fills count="7"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' + ''.join(map(fill, ['1F3A5F', 'CDEFD8', 'FFE9B8', 'E3E8EF', 'F8C9C9'])) + '</fills>'
              '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="6">' + xf(0, 0) + xf(1, 2) + ''.join(xf(0, i) for i in (3, 4, 5, 6)) + '</cellXfs></styleSheet>')
    types = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
    rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    pkg = 'http://schemas.openxmlformats.org/package/2006/'
    n = range(1, len(sheets) + 1)
    os.makedirs('AUDIT', exist_ok=True)
    with zipfile.ZipFile(XLSX, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', f'<Types xmlns="{pkg}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="{types}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="{types}styles+xml"/>' + ''.join(f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="{types}worksheet+xml"/>' for i in n) + '</Types>')
        z.writestr('_rels/.rels', f'<Relationships xmlns="{pkg}relationships"><Relationship Id="r1" Type="{rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        z.writestr('xl/workbook.xml', f'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="{rel}"><sheets>' + ''.join(f'<sheet name="{s[0]}" sheetId="{i}" r:id="r{i}"/>' for i, s in enumerate(sheets, 1)) + '</sheets></workbook>')
        z.writestr('xl/_rels/workbook.xml.rels', f'<Relationships xmlns="{pkg}relationships">' + ''.join(f'<Relationship Id="r{i}" Type="{rel}/worksheet" Target="worksheets/sheet{i}.xml"/>' for i in n) + f'<Relationship Id="r{len(sheets) + 1}" Type="{rel}/styles" Target="styles.xml"/></Relationships>')
        z.writestr('xl/styles.xml', styles)
        for i, s in enumerate(sheets, 1):
            z.writestr(f'xl/worksheets/sheet{i}.xml', s[1])


if '--record' in sys.argv:
    record()
if '--ui' in sys.argv:
    HUBS, NAMES = nav()
    join_ui()
ROWS = load()
if '--missing' in sys.argv:
    print('\n'.join(f'{p} | {k}:{c}' for p, c, k, _, ids in coverage(ROWS) if not ids))
    sys.exit()
markdown(ROWS)
excel(ROWS)
print(len(ROWS), 'rows:', ', '.join(f'{v} {k.lower()}' for k, v in Counter(map(state, ROWS.values())).items()))
