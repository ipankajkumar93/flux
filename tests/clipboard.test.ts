// U-X8: copying works over plain HTTP (no navigator.clipboard outside secure contexts) via the
// textarea + execCommand fallback, and reports failure so screens can tell the user.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyText } from '../src/lib/clipboard';
import { readSource } from './helpers/source';

function fakeDoc(execResult: boolean | 'throw') {
  const appended: { value: string; removed: boolean }[] = [];
  const doc = {
    activeElement: null,
    body: {
      appendChild: (el: { value: string; removed: boolean }) => {
        appended.push(el);
        return el;
      }
    },
    createElement: () => {
      const el = {
        value: '',
        removed: false,
        style: {},
        setAttribute() {},
        select() {},
        remove() {
          el.removed = true;
        }
      };
      return el;
    },
    execCommand: () => {
      if (execResult === 'throw') throw new Error('nope');
      return execResult;
    }
  };
  return { doc: doc as unknown as Document, appended };
}

test('uses navigator.clipboard when it exists', async () => {
  let got = '';
  const ok = await copyText('abc', { clipboard: { writeText: async (t) => void (got = t) }, doc: undefined });
  assert.equal(ok, true);
  assert.equal(got, 'abc');
});

test('plain HTTP (no navigator.clipboard): falls back to execCommand and cleans up', async () => {
  const { doc, appended } = fakeDoc(true);
  assert.equal(await copyText('key-123', { clipboard: undefined, doc }), true);
  assert.equal(appended[0]?.value, 'key-123');
  assert.equal(appended[0]?.removed, true);
});

test('clipboard API rejected: still tries the fallback; reports failure when both fail', async () => {
  const reject = { writeText: async () => Promise.reject(new Error('denied')) };
  assert.equal(await copyText('x', { clipboard: reject, doc: fakeDoc(true).doc }), true);
  assert.equal(await copyText('x', { clipboard: reject, doc: fakeDoc(false).doc }), false);
  assert.equal(await copyText('x', { clipboard: undefined, doc: fakeDoc('throw').doc }), false);
  assert.equal(await copyText('x', { clipboard: undefined, doc: undefined }), false);
});

test('screens copy through the shared helper and say when copying is blocked', () => {
  for (const f of ['src/screens/Tailscale.svelte', 'src/screens/SystemLog.svelte']) {
    const s = readSource(f);
    assert.match(s, /copyText\(/, f);
    assert.doesNotMatch(s, /navigator\.clipboard/, f);
    assert.match(s, /Copy is blocked by the browser/, f);
  }
  assert.match(readSource('src/components/beacons/BeaconsPairingCodes.svelte'), /copyToClipboard\(clean\)/);
});
