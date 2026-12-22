// U-TD4a: browser-side login back-off (UX-only guard, NOT security).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  backoffSecondsFor,
  clearLoginBackoff,
  LOGIN_BACKOFF_KEY,
  readBackoff,
  recordLoginFailure,
  defaultStore,
  remainingSeconds
} from '../src/lib/loginBackoff';

const mem = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m
  };
};

test('exponential backoff schedule caps at 30 seconds', () => {
  assert.equal(backoffSecondsFor(0), 0);
  assert.equal(backoffSecondsFor(1), 1);
  assert.equal(backoffSecondsFor(2), 2);
  assert.equal(backoffSecondsFor(3), 4);
  assert.equal(backoffSecondsFor(4), 8);
  assert.equal(backoffSecondsFor(5), 16);
  assert.equal(backoffSecondsFor(6), 30);
  assert.equal(backoffSecondsFor(99), 30);
});

test('failure count and wait persist across reload, tolerate bad JSON, and clear on success', () => {
  const s = mem();
  const s1 = recordLoginFailure(1000, s);
  assert.equal(s1.fails, 1);
  assert.equal(remainingSeconds(s1, 1000), 1);
  assert.equal(remainingSeconds(readBackoff(s), 2001), 0);

  const s2 = recordLoginFailure(2000, s);
  assert.equal(s2.fails, 2);
  assert.equal(remainingSeconds(s2, 2000), 2);

  s.m.set(LOGIN_BACKOFF_KEY, '{broken');
  assert.deepEqual(readBackoff(s), { fails: 0, untilMs: 0 });

  clearLoginBackoff(s);
  assert.deepEqual(readBackoff(s), { fails: 0, untilMs: 0 });
});

test('Login.svelte wires backoff only on wrong credentials (code 6) and clears on success', () => {
  const src = readFileSync('src/components/Login.svelte', 'utf8');
  assert.match(src, /recordLoginFailure\(\)/);
  assert.match(src, /clearLoginBackoff\(\)/);
  assert.match(src, /disabled=\{busy \|\| waitSec > 0\}/);
  assert.match(src, /stopWaitTimer\(\)/);
});

test('a tampered or future-dated wait never locks the form for longer than 30 s', () => {
  assert.equal(remainingSeconds({ fails: 3, untilMs: 1e15 }, 0), 30);
  assert.equal(remainingSeconds({ fails: 3, untilMs: Number.NaN }, 0), 0);
  const s = mem();
  s.m.set(LOGIN_BACKOFF_KEY, JSON.stringify({ fails: 2, untilMs: Date.now() + 3_600_000 }));
  assert.equal(remainingSeconds(readBackoff(s)), 30);
});

test('blocked sessionStorage (SecurityError) falls back to memory instead of throwing', () => {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() {
      throw new DOMException('blocked', 'SecurityError');
    }
  });
  try {
    const store = defaultStore();
    assert.doesNotThrow(() => recordLoginFailure(1000, store));
    assert.equal(readBackoff(store).fails, 1);
    assert.doesNotThrow(() => readBackoff());
    clearLoginBackoff(store);
    assert.equal(readBackoff(store).fails, 0);
  } finally {
    if (desc) Object.defineProperty(globalThis, 'sessionStorage', desc);
    else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  }
});

test('the countdown is not inside the live announcement', () => {
  const src = readFileSync('src/components/Login.svelte', 'utf8');
  assert.match(src, /<span aria-hidden="true">\{tr\('login\.retryIn'/);
  assert.doesNotMatch(src, /login\.waitRetry/);
});
