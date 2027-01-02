// "Loading…" has the size of what comes next (src/lib/loadingShape.ts), and it is the only way to show that something loads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { HUBS, nav } from '../src/lib/nav';
import { afterLoading } from '../src/lib/uiMotion';

const storage = new Map<string, string>();
let refuse = false;
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => {
      if (refuse) throw new Error('not allowed');
      return storage.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (refuse) throw new Error('full');
      storage.set(k, v);
    },
    removeItem: (k: string) => void storage.delete(k)
  }
});
const { lower, measure, placeOf, rememberShape, shapeFor } = await import('../src/lib/loadingShape');
const KEY = 'flux-loading-shapes';
const shape = (w: number, h = 300) => ({ w, h, b: [[0, 0, 1000, h]] as [number, number, number, number][] });

test('what this browser saw comes before the shipped sizes; another layout width does not count', () => {
  storage.clear();
  const shipped = { devices: [shape(343, 900), shape(1100, 400)] };
  assert.equal(shapeFor('devices', 1160, shipped)?.h, 400);
  assert.equal(shapeFor('devices', 330, shipped)?.h, 900);
  assert.equal(shapeFor('devices', 640, shipped), null, 'between phone and desktop: no guess');
  assert.equal(shapeFor('nowhere', 1100, shipped), null);
  assert.equal(shapeFor('devices', 0, shipped), null, 'not on the screen');
  rememberShape('devices', shape(1100, 520));
  assert.equal(shapeFor('devices', 1160, shipped)?.h, 520);
  assert.equal(shapeFor('devices', 330, shipped)?.h, 900, 'the phone layout is still the shipped one');
  rememberShape('devices', shape(1120, 530));
  assert.equal(shapeFor('devices', 1100, shipped)?.h, 530, 'the last visit counts');
});

test('the memory stays small, and the places used last stay', () => {
  storage.clear();
  for (let i = 0; i < 200; i++) rememberShape(`p${i}`, shape(1000));
  rememberShape('p60', shape(1000));
  const places = Object.keys(JSON.parse(storage.get(KEY)!) as object);
  assert.equal(places.length, 150);
  assert.ok(places.includes('p60') && places.includes('p199') && !places.includes('p0'));
  for (const w of [300, 400, 600, 900, 1400]) rememberShape('wide', shape(w));
  assert.equal((JSON.parse(storage.get(KEY)!) as Record<string, unknown[]>).wide!.length, 3);
});

test('broken, foreign or refused storage is the same as none', () => {
  for (const bad of [
    '[',
    'null',
    '[]',
    '{"devices":5}',
    '{"devices":[{"w":1000,"h":"1","b":[]}]}',
    '{"devices":[{"w":1000,"h":9e9,"b":[]}]}',
    '{"devices":[{"w":1000,"h":9,"b":[[0,0,"url(x)",1]]}]}'
  ]) {
    storage.set(KEY, bad);
    assert.equal(shapeFor('devices', 1000, {}), null, bad);
  }
  refuse = true;
  try {
    assert.equal(shapeFor('devices', 1000, {}), null);
    rememberShape('devices', shape(1000));
  } finally {
    refuse = false;
    storage.clear();
  }
});

/** Enough of an element for `measure`. */
const el = (cls: string, [left, top, width, height]: [number, number, number, number], children: unknown[] = []) =>
  ({
    children,
    matches: (sel: string) => sel.split(', ').includes(`.${cls}`),
    getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height })
  }) as unknown as Element;

test('measured are the outer cards, in shares of the width; tabs and notes only take their space', () => {
  const inner = el('panel', [30, 90, 100, 20]);
  const got = measure(
    [
      el('seg', [20, 10, 400, 40]),
      el(
        'home-cards',
        [20, 60, 1000, 200],
        [el('hcard', [20, 60, 490, 200], [inner]), el('hcard', [530, 60, 490, 200])]
      )
    ],
    { left: 20, width: 1000 }
  );
  assert.deepEqual(got, {
    w: 1000,
    h: 250,
    b: [
      [0, 50, 490, 200],
      [510, 50, 490, 200]
    ]
  });
  assert.equal(measure([el('panel', [0, 0, 0, 0])], { left: 0, width: 1000 }), null, 'hidden: no size');
  assert.equal(measure([], { left: 0, width: 0 }), null, 'not on the screen');
  assert.deepEqual(
    measure([], { left: 0, width: 1000 }),
    { w: 1000, h: 0, b: [] },
    'nothing came: no space for it the next time'
  );
});

test('a page title that still grows (its buttons come later) counts, so the cards do not move down', () => {
  const head = el('page-head', [0, 100, 300, 70]);
  const box = el('loading-box', [0, 186, 300, 10]);
  Object.assign(box, { parentElement: { children: [head, box] } });
  assert.equal(lower(box, { ...shape(300), t: 136 }), 50, 'the title was 50 px taller the last time');
  assert.equal(lower(box, { ...shape(300), t: 60 }), 0, 'never upwards');
  assert.equal(lower(box, shape(300)), 0, 'measured without a title');
  Object.assign(box, { parentElement: { children: [box] } });
  assert.equal(lower(box, { ...shape(300), t: 136 }), 0, 'no title here');
});

test('the place is the address, without anything else a person may have typed into it', () => {
  assert.equal(placeOf(['wi-fi-mesh', 'main-wi-fi', '2.4ghz', 'ssid-2']), 'wi-fi-mesh/main-wi-fi/2.4ghz/ssid-2');
  assert.equal(placeOf(['devices', '', 'My Phone', '<b>', 'x'.repeat(50)]), 'devices');
});

test('the shipped sizes are complete and valid', () => {
  const all = JSON.parse(readFileSync('src/lib/loadingShapes.json', 'utf8')) as Record<
    string,
    ReturnType<typeof shape>[]
  >;
  // Every page of the navigation: a new page needs `npm run shapes`.
  const hubs = Object.entries(HUBS);
  const pages = [
    ...nav.flatMap((g) => g.items.map((i) => i.id)).filter((id) => !HUBS[id]),
    ...hubs.flatMap(([hub, h]) => h.tabs.map((t) => `${hub}/${t.id}`))
  ];
  const without = pages.flatMap((place) =>
    [347, 1136].filter((w) => !shapeFor(`${place}:page`, w, all)).map((w) => `${place} at ${w} px`)
  );
  assert.deepEqual(without, [], 'run npm run shapes');
  for (const width of [313, 843]) assert.ok(shapeFor('ap-overview', width, all), 'Manage access point');
  assert.ok(shapeFor('device', 342, all), 'the side window of a device');
  for (const place of Object.keys(all)) assert.match(place, /^[a-z0-9.:/-]+$/, 'no names, no addresses');
});

test('what takes the place of "Loading…" fades in; a page title that was there does not', () => {
  const node = (cls: string) =>
    ({
      nodeType: 1,
      matches: (s: string) => s.split(', ').includes(`.${cls}`),
      querySelector: () => null
    }) as unknown as HTMLElement;
  const parent = {} as Node;
  const [title, card] = [node('page-head'), node('panel')];
  const list = (...n: unknown[]) => n as unknown as NodeList;
  const records = [
    { target: parent, removedNodes: list(node('loading-box')), addedNodes: list() },
    { target: parent, removedNodes: list(), addedNodes: list(title, card) }
  ];
  assert.deepEqual(afterLoading(records), [card]);
  assert.deepEqual(afterLoading(records.slice(1)), [], 'nothing was loading');
});

test('no other loading look anywhere: everything uses Loading.svelte', () => {
  for (const f of globSync('src/**/*.svelte')) {
    const s = readFileSync(f, 'utf8');
    assert.doesNotMatch(s, /class="[^"]*\bskel\b/, f);
    if (!f.endsWith('Loading.svelte')) assert.doesNotMatch(s, /<p[^>]*>\{tr\('common\.loading'/, f);
    // A branch for loading shows it with the shared component.
    for (const m of s.matchAll(/\{(?:#|:else )if (?:\w*[lL]oading\w*|loading && [^}]*)\}\s*(<[^\n]*)/g))
      assert.match(m[1]!, /^<Loading\b/, `${f}: ${m[0]}`);
  }
});
