// The Channel Scanner's rules. scripts/test/autochan-checks.sh runs the same cases through the router's
// own check, so the page and the router always name the same channel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  blockChannels,
  blockStart,
  candidateChannels,
  overlapShare,
  pickChannel,
  sameBlock,
  type PickInput
} from '../src/lib/channelPick';

const cases = JSON.parse(readFileSync('tests/fixtures/channel-pick.json', 'utf8')) as {
  name: string;
  in: PickInput;
  ch: number | null;
}[];
for (const c of cases) {
  test(`shared case: ${c.name}`, () => assert.equal(pickChannel(c.in)?.ch ?? null, c.ch));
}

test('blocks follow the channel width', () => {
  assert.deepEqual(blockChannels('5', 44, 80), [36, 40, 44, 48]);
  assert.deepEqual(blockChannels('5', 157, 40), [157, 161]);
  assert.equal(blockStart('5', 165, 80), 165, 'a block of its own');
  assert.equal(blockStart('5', 37, 20), -1);
  assert.deepEqual(blockChannels('5', 37, 20), []);
  assert.deepEqual(blockChannels('24', 6, 40), [6]);
  assert.equal(sameBlock('5', 149, 153, 80), true);
  assert.equal(sameBlock('5', 149, 153, 20), false);
  assert.equal(sameBlock('24', 6, 6, 20), true);
  assert.equal(sameBlock('5', 37, 38, 20), false);
});

test('radar channels and channels the country forbids are never candidates', () => {
  const all = [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 149, 153, 157, 161, 165];
  assert.deepEqual(candidateChannels('5', 80, all, true), [36, 149]);
  assert.deepEqual(candidateChannels('5', 40, all, true), [36, 44, 149, 157]);
  assert.deepEqual(candidateChannels('5', 80, all, false), [36]);
  assert.deepEqual(candidateChannels('5', 160, all, true), []);
  assert.deepEqual(candidateChannels('5', 80, [36, 40, 44], true), [], 'the whole block must be allowed');
  assert.deepEqual(candidateChannels('24', 20, [1, 2, 3, 4, 5, 6], true), [1, 6]);
  assert.deepEqual(candidateChannels('6', 80, [1, 5, 9, 13], true), [5]);
});

test('a neighbour without a channel weighs nothing', () => assert.equal(overlapShare('24', 1, 0, 20), 0));
