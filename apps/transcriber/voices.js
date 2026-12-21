import { rate, split } from './review.js';

// Cluster IDs are local to a call. Prefix each batch with short, separated
// examples of earlier voices and match by the time covered in those examples.
export function matchVoices(local, anchors, offset, duration, count) {
  const scores = [];
  const nextId = anchors.reduce((n, anchor) => Math.max(n, anchor.id + 1), 0);
  for (const { id, start, end } of anchors) {
    for (const turn of local) {
      const overlap = Math.min(end, turn.end) - Math.max(start, turn.start);
      if (overlap > 0.25) scores.push({ id, speaker: turn.speaker, overlap });
    }
  }
  const ids = new Map(), used = new Set();
  for (const { id, speaker } of scores.sort((a,b) => b.overlap - a.overlap)) {
    if (ids.has(speaker) || used.has(id)) continue;
    ids.set(speaker, id);
    used.add(id);
  }
  const turns = [];
  for (const turn of local) {
    const start = Math.max(0, turn.start - offset);
    const end = Math.min(duration, turn.end - offset);
    if (end <= start) continue;
    if (!ids.has(turn.speaker)) {
      let id = nextId;
      while (used.has(id)) id++;
      if (count && id >= count) {
        id = 0;
        while (used.has(id)) id++;
      }
      ids.set(turn.speaker, id);
      used.add(id);
    }
    turns.push({ start, end, speaker: ids.get(turn.speaker) });
  }
  return turns;
}

export function voiceWorkers(mode, cores) {
  if (mode === 'low') return 1;
  return Math.max(1, mode === 'full' ? cores : Math.ceil(cores * 0.8));
}

function request(worker, data, signal) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish('Speaker detection timed out.'), 15 * 60 * 1000);
    const abort = () => finish('Cancelled.');
    function finish(error, reply) {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      if (error) reject(new Error(error));
      else resolve(reply);
    }
    signal.addEventListener('abort', abort, { once: true });
    worker.onerror = event => finish(event.message || 'Speaker worker failed.');
    worker.onmessageerror = () => finish('Could not read speaker results.');
    worker.onmessage = event => finish(event.data.error, event.data);
    try {
      if (signal.aborted) return abort();
      worker.postMessage(data, data.audio ? [data.audio.buffer] : []);
    } catch (error) { finish(error.message); }
  });
}

function batchAudio(samples, start, end, anchors, prefix) {
  const offset = prefix * rate;
  const audio = new Float32Array(offset + end - start);
  const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
  function copy(from, length, at) {
    for (let i = 0; i < length; i++) audio[at + i] = samples[from + i] * scale;
  }
  if (!anchors.length && prefix) copy(0, offset - rate, 0);
  for (const anchor of anchors) copy(anchor.from, anchor.length, anchor.start * rate);
  copy(start, end - start, offset);
  return audio;
}

export function voiceBatchSize(length, limit) {
  const maximum = 300 * rate;
  // Divide shorter recordings evenly, retaining a minute of context when possible.
  if (limit === 1 || length > limit * maximum) return maximum;
  return Math.max(60 * rate, Math.ceil(length / limit));
}

export async function identify(samples, count, signal, update, limit = voiceWorkers('auto', navigator.hardwareConcurrency || 2),
  create = () => new Worker('./voices-worker.js?v=5')) {
  const workers = [];
  const references = [];
  const result = [];
  const size = voiceBatchSize(samples.length, limit);
  const total = Math.ceil(samples.length / size);
  const jobs = Array.from({ length: total }, (_, i) => i);
  let completed = 0;
  try {
    while (jobs.length) {
      const target = Math.min(limit, jobs.length);
      while (workers.length > target) workers.pop().terminate();
      while (workers.length < target) {
        let worker;
        try {
          update('Preparing speaker workers · ' + (workers.length + 1) + ' of ' + target, completed, total);
          worker = create();
          await request(worker, { count }, signal);
          workers.push(worker);
        } catch (error) {
          worker?.terminate();
          if (!workers.length || signal.aborted) throw error;
          limit = workers.length;
          break;
        }
      }
      const anchors = references.map((ref, id) => ({ ...ref, id })).filter(Boolean)
        .slice(0, 12).map((ref, i) => ({
          ...ref, start: i * 5, end: i * 5 + ref.length / rate
        }));
      const wave = jobs.splice(0, Math.min(target, workers.length));
      let active = wave.length;
      function report() {
        const percent = Math.floor(completed * 100 / total);
        const running = active ? ' · ' + active + (active === 1 ? ' active worker' : ' active workers') : '';
        update('Identifying speakers · ' + percent + '% · ' + completed + '/' + total +
          ' batches complete' + running, completed, total);
      }
      report();
      // On the first wave, all workers hear the same opening excerpt. Batch zero
      // already contains it. Other batches get a copy plus one second of silence.
      const opening = !anchors.length && wave.length > 1 ? Math.min(45, Math.floor(size / rate)) : 0;
      const outputs = await Promise.allSettled(wave.map(async (index, i) => {
        const start = index * size;
        const end = Math.min(start + size, samples.length);
        try {
          const prefix = opening && index !== 0 ? opening + 1 : anchors.length * 5;
          const audio = batchAudio(samples, start, end, anchors, prefix);
          const reply = await request(workers[i], { audio }, signal);
          completed++;
          return { local: reply.turns, prefix, duration: (end - start) / rate };
        } finally {
          active--;
          if (!signal.aborted) report();
        }
      }));
      if (signal.aborted) throw new Error('Cancelled.');
      for (let i = outputs.length - 1; i >= 0; i--) {
        if (outputs[i].status !== 'rejected') continue;
        workers.splice(i, 1)[0].terminate();
        if (!workers.length) {
          if (limit === 1 || wave.length === 1) throw outputs[i].reason;
          limit = 1;
        } else limit = workers.length;
        jobs.unshift(wave[i]);
      }
      // Use one common numbering for the excerpt even when workers finish out of order.
      if (opening) {
        const first = outputs.find(output => output.status === 'fulfilled');
        const ids = new Map();
        for (const { start, end, speaker } of first?.value.local ?? []) {
          if (start >= opening) continue;
          if (!ids.has(speaker)) ids.set(speaker, ids.size);
          anchors.push({ id: ids.get(speaker), start, end: Math.min(end, opening) });
        }
      }
      outputs.forEach((output, i) => {
        if (output.status !== 'fulfilled') return;
        const cursor = wave[i] * size;
        const { local, prefix, duration } = output.value;
        const turns = matchVoices(local, anchors, prefix, duration, count);
        for (const {start, end, speaker} of turns) {
          const length = Math.min(4 * rate, Math.floor((end - start) * rate));
          if (!references[speaker] || length > references[speaker].length) {
            references[speaker] = { from: cursor + Math.floor(((start + end) * rate - length) / 2), length };
          }
          result.push({ start: start + cursor / rate, end: end + cursor / rate, speaker });
        }
      });
    }
    if (!result.length) throw new Error('No voices detected.');
    return result.sort((a, b) => a.start - b.start);
  } finally {
    for (const worker of workers) worker.terminate();
  }
}

// Preserve all audio. Divide overlaps at their midpoint and flag ambiguous turns.
export function speakerRanges(samples, turns) {
  const ids = new Map();
  const spans = [];
  for (const { start, end, speaker } of turns) {
    const from = Math.max(0, Math.round(start * rate));
    const to = Math.min(samples.length, Math.round(end * rate));
    if (!(to > from)) continue;
    if (!ids.has(speaker)) ids.set(speaker, ids.size + 1);
    const id = ids.get(speaker);
    const last = spans.at(-1);
    if (last && last.id === id && from - last.end < rate * 2) {
      last.end = Math.max(last.end, to);
    } else if (last && from < last.end) {
      last.overlap = true;
      if (to <= last.end) continue;
      last.end = Math.round((from + last.end) / 2);
      spans.push({ start: last.end, end: to, id, overlap: true });
    } else {
      spans.push({ start: from, end: to, id });
    }
  }
  if (!spans.length) throw new Error('No usable speaker intervals.');
  const ranges = [];
  function add(start, end, id, overlap = false) {
    if (end <= start) return;
    for (const [a, b] of split(samples.subarray(start, end))) {
      ranges.push([start + a, start + b, id, overlap]);
    }
  }
  let cursor = 0;
  spans.forEach((span, i) => {
    const next = spans[i + 1]?.start ?? samples.length;
    const start = span.start - cursor < 2 * rate ? cursor : span.start - rate / 4;
    const gap = next - span.end;
    const end = gap < 2 * rate
      ? (i + 1 === spans.length ? next : span.end + Math.floor(gap / 2))
      : span.end + rate / 4;
    add(cursor, start, 0);
    add(start, end, span.id, span.overlap);
    cursor = end;
  });
  add(cursor, samples.length, 0);
  return ranges;
}

export function clock(sample, precise = false) {
  const ms = Math.round(sample * 1000 / rate);
  const two = n => String(Math.floor(n)).padStart(2, '0');
  return [two(ms / 3600000), two(ms / 60000 % 60), two(ms / 1000 % 60)].join(':') +
    (precise ? ',' + String(ms % 1000).padStart(3, '0') : '');
}

export function render(rows, names, timestamps, format) {
  return rows.filter(row => row.text.trim()).map(({ start, end, id, text }, i) => {
    const name = id === undefined ? '' : names[id]?.trim() || (id ? 'Speaker ' + id : 'Unknown');
    const label = name ? name + ': ' : '';
    if (format === 'srt') {
      return (i + 1) + '\n' + clock(start, true) + ' --> ' + clock(end, true) +
        '\n' + label + text.trim().replace(/\s*\n\s*/g, ' ');
    }
    const prefix = timestamps ? '[' + clock(start) + '] ' : '';
    return prefix + (format === 'md' && label ? '**' + label.trim() + '** ' : label) + text.trim();
  }).join('\n\n');
}
