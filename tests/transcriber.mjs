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

assert.deepEqual(review('Здравей!', 'bulgarian'), []);
assert.deepEqual(review('One two three', 'english'), []);
assert.deepEqual(review('test', 'bulgarian'), ['Check alphabet']);
assert.deepEqual(review('да да да', 'bulgarian'), ['Repeated phrase']);
assert.deepEqual(review('', 'english', true), ['Silence']);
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

import { plan, runPool } from '../apps/transcriber/pool.js';

assert.equal(plan(voiceWorkers('auto', 15), false, 533).workers, 12);
assert.equal(plan(voiceWorkers('auto', 8), false, 533).workers, 7);
assert.equal(plan(voiceWorkers('full', 16), false, 533).workers, 16);
assert.equal(plan(12, false, 533, 3).workers, 3);
assert.equal(plan(12, false, 1).workers, 1);
assert.deepEqual(plan(12, true, 533), { workers: 1, threads: 12 });

// Simulate the long-recording handoff and a failed allocation after warm-up.
async function testRamp(failAt) {
  const started = [], updates = [], rows = [];
  const task = runPool({
    ...plan(voiceWorkers('auto', 15), false, 533),
    samples: new Float32Array([0.1]), ranges: Array.from({length: 533}, () => [0, 1]),
    language: 'english', rows, signal: new AbortController().signal,
    update(done, ready, download, target) { updates.push([ready, target]); },
    create() {
      if (started.length === failAt) throw new Error('Insufficient memory');
      const worker = {
        terminate() { this.stopped = true; },
        postMessage({ i }) { this.i = i; }
      };
      started.push(worker);
      return worker;
    }
  });
  for (const worker of started) worker.onmessage({data: {ready: true}});
  const size = failAt || 12;
  assert.equal(started.length, size);
  assert.deepEqual(updates.at(-1), [size, size]);
  for (let i = 0; i < 533; i++) {
    const worker = started[i % size];
    assert.equal(worker.i, i);
    worker.onmessage({data: {i, text: String(i)}});
  }
  await task;
  assert.equal(rows.length, 533);
  assert.ok(started.every(worker => worker.stopped));
}
await testRamp();
await testRamp(5);

async function testPool(cancel) {
  const workers = [], rows = [], signal = {};
  signal.addEventListener = (_, handler) => { signal.abort = handler; };
  const task = runPool({
    workers: 2, threads: 1, samples: cancel ? new Float32Array([1, 2, 3]) : new Int16Array([0, -16384, 8192]),
    ranges: [[0, 1], [1, 2], [2, 3]], language: 'bulgarian', rows, signal,
    update() {},
    create() {
      const worker = {
        postMessage(data) { this.last = data; },
        send(data) { this.onmessage({ data }); },
        terminate() { this.stopped = true; }
      };
      workers.push(worker);
      return worker;
    }
  });
  workers[0].send({ ready: true });
  workers[1].send({ ready: true });
  assert.ok(workers[1].last.audio instanceof Float32Array);
  assert.equal(workers[1].last.audio[0], cancel ? 2 : -0.5);
  workers[1].send({ i: 1, text: 'second' });
  assert.equal(workers[1].last.i, 2);
  if (cancel) {
    signal.abort();
    await assert.rejects(task, /Cancelled/);
  } else {
    workers[1].send({ error: 'failed' });
    workers[0].send({ i: 0, text: 'first' });
    assert.equal(workers[0].last.i, 2);
    workers[0].send({ i: 2, text: 'third' });
    await task;
    assert.deepEqual(rows.map(row => row.text), ['first', 'second', 'third']);
  }
  assert.ok(workers.every(worker => worker.stopped));
}
await testPool(false);
await testPool(true);

import { clock, render, speakerRanges, matchVoices } from '../apps/transcriber/voices.js';

// Local cluster numbers can reverse between batches. Reference audio must
// never appear as an extra turn or change the timestamps in the real clip.
const anchors = [{ id: 0, start: 0, end: 4 }, { id: 1, start: 5, end: 9 }];
const local = [
  { speaker: 1, start: 0, end: 4 }, { speaker: 0, start: 5, end: 9 },
  { speaker: 0, start: 10, end: 13 }, { speaker: 1, start: 14, end: 17 },
  { speaker: 2, start: 17, end: 21 }
];
assert.deepEqual(matchVoices(local, anchors, 10, 10, 0), [
  { speaker: 1, start: 0, end: 3 }, { speaker: 0, start: 4, end: 7 },
  { speaker: 2, start: 7, end: 10 }
]);
assert.deepEqual(matchVoices(local.slice(0, 2), anchors, 10, 10, 2), []);

const voices = speakerRanges(samples, [
  { start: 0, end: 4, speaker: 7 },
  { start: 3, end: 8, speaker: 2 },
  { start: 9, end: 61, speaker: 7 }
]);
assert.equal(voices[0][0], 0);
assert.equal(voices.at(-1)[1], samples.length);
assert.equal(voices[0][1], rate * 3.5);
assert.ok(voices[0][3] && voices[1][3]);
assert.equal(voices[1][2], 2);
assert.equal(voices.at(-1)[2], 1);
voices.forEach(([a, b], i) => {
  if (i) assert.equal(a, voices[i - 1][1]);
  assert.ok(b > a && b - a <= 29 * rate);
});
assert.equal(clock(7697 * rate), '02:08:17');
const edited = [{ id: 1, start: 0, end: rate * 3.5, text: 'Здравей!' }];
assert.equal(render(edited, {}, false, 'txt'), 'Speaker 1: Здравей!');
assert.equal(render(edited, {1:'Иван'}, true, 'md'), '[00:00:00] **Иван:** Здравей!');
assert.equal(render(edited, {1:'Иван'}, false, 'srt'), '1\n00:00:00,000 --> 00:00:03,500\nИван: Здравей!');

import { identify, voiceWorkers, voiceBatchSize } from '../apps/transcriber/voices.js';

assert.equal(voiceBatchSize(rate * 240, 2), rate * 120);
assert.equal(voiceBatchSize(rate * 30, 4), rate * 60);
assert.equal(voiceBatchSize(rate * 7697, 4), rate * 300);

assert.equal(voiceWorkers('low', 8), 1);
assert.equal(voiceWorkers('auto', 8), 7);
assert.equal(voiceWorkers('high', 8), 7);
assert.equal(voiceWorkers('full', 8), 8);
assert.equal(voiceWorkers('auto', 16), 13);
assert.equal(voiceWorkers('full', 1), 1);

async function testParallelDetection(mode) {
  const size = rate * 300;
  const samples = new Int16Array(size * 2 + rate * 2);
  samples[0] = 16384;
  const controller = new AbortController();
  const workers = [], progress = [];
  let previous, active = 0, peak = 0, attempts = 0;
  function create() {
    const worker = {
      terminate() { this.stopped = true; },
      postMessage({ audio }) {
        const send = data => this.onmessage({ data });
        if (!audio) return send({ ready: true });
        if (audio[0] !== 0.5) throw Error('Missing shared sample');
        const index = attempts++;
        const offset = index === 0 ? 0 : index === 1 ? 46 : 5;
        const speaker = index % 2;
        const turns = [{ start: 0, end: 1, speaker }];
        if (offset) turns.push({ start: offset, end: offset + 1, speaker });
        const finish = () => {
          active--;
          send(index === 1 && mode === 'retry' ? { error: 'Memory pressure' } : { turns });
        };
        peak = Math.max(peak, ++active);
        if (index === 0) previous = finish;
        else if (index === 1 && mode === 'cancel') controller.abort();
        else {
          finish();
          if (index === 1) previous(); // second concurrent job completes first
        }
      }
    };
    workers.push(worker);
    return worker;
  }
  const task = identify(samples, 0, controller.signal, (_, done) => progress.push(done), 2, create);
  if (mode === 'cancel') await assert.rejects(task, /Cancelled/);
  else {
    const turns = await task;
    assert.deepEqual(turns.map(t => [t.start, t.speaker]), [[0, 0], [300, 0], [600, 0]]);
    assert.equal(attempts, mode === 'retry' ? 4 : 3);
    assert.deepEqual([...new Set(progress)], [0, 1, 2, 3]);
    assert.ok(progress.every((n, i) => !i || n >= progress[i - 1]));
  }
  assert.equal(peak, 2);
  assert.ok(workers.every(worker => worker.stopped));
}
await testParallelDetection('normal');
await testParallelDetection('retry');
await testParallelDetection('cancel');
