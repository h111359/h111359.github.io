// Run with Node 22.12+ from the repository root using node tests/transcriber.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { split, rate, review } from '../apps/transcriber/review.js';

for (const suffix of ['', '-bg']) {
  const page = name => readFileSync(name + suffix + '.html', 'utf8');
  assert.ok(page('index').includes('href="apps' + suffix + '.html"'));
  assert.ok(page('apps').includes('href="apps/transcriber/index.html"'));
  assert.equal(page('apps').match(/href="apps\//g).length, 7);
}

assert.deepEqual(review(['Здравей!', 'здравей', 'Здравей.'], 'bulgarian'), []);
assert.deepEqual(review(['One', 'one', 'two'], 'english'), ['Different wording']);
assert.deepEqual(review(['test'], 'bulgarian'), ['Check alphabet']);
assert.deepEqual(review(['да да да'], 'bulgarian'), ['Repeated phrase']);
assert.deepEqual(review([''], 'english', true), ['Silence']);
const samples = new Float32Array(61 * rate).fill(0.5);
samples.fill(0, 23 * rate, 24 * rate);
const ranges = split(samples);
assert.equal(ranges[0][0], 0);
assert.ok(ranges[0][1] > 23 * rate && ranges[0][1] < 24 * rate);
assert.equal(ranges.at(-1)[1], samples.length);
ranges.forEach(([start, end], i) => {
  assert.ok(end > start && end - start <= 29 * rate);
  if (i) assert.equal(start, ranges[i - 1][1]);
});
