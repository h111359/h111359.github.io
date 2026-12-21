import { rate, split } from './review.js';

// Cluster IDs are local to a call. Prefix each batch with short, separated
// examples of earlier voices and match by the time covered in those examples.
export function matchVoices(local, anchors, offset, duration, count) {
  const scores = [];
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
      let id = anchors.length;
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

export function identify(samples, count, signal, update) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('./voices-worker.js?v=5');
    const size = 300 * rate;
    const total = Math.ceil(samples.length / size);
    const references = [];
    const result = [];
    let cursor = 0, end, anchors, offset, timer;
    function finish(error) {
      clearTimeout(timer);
      worker.terminate();
      signal.removeEventListener('abort', abort);
      if (error) reject(new Error(error));
      else if (!result.length) reject(new Error('No voices detected.'));
      else resolve(result);
    }
    const abort = () => finish('Cancelled.');
    signal.addEventListener('abort', abort, { once: true });
    function timeout() {
      clearTimeout(timer);
      timer = setTimeout(() => finish('Speaker detection timed out. Check available memory and your connection.'), 15 * 60 * 1000);
    }
    function send() {
      if (cursor >= samples.length) return finish();
      end = Math.min(cursor + size, samples.length);
      const n = Math.floor(cursor / size) + 1;
      update('Identifying speakers · batch ' + n + ' of ' + total, n - 1, total);
      // Limit reference overhead even if the automatic detector over-splits.
      anchors = references.slice(0, 12).map(({ from, length }, id) => ({
        id, from, length, start: id * 5, end: id * 5 + length / rate
      }));
      offset = anchors.length * 5;
      const audio = new Float32Array(offset * rate + end - cursor);
      const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
      function copy(from, length, at) {
        for (let i = 0; i < length; i++) audio[at + i] = samples[from + i] * scale;
      }
      for (const anchor of anchors) copy(anchor.from, anchor.length, anchor.start * rate);
      copy(cursor, end - cursor, offset * rate);
      timeout();
      worker.postMessage({ audio }, [audio.buffer]);
    }
    worker.onerror = event => finish(event.message || 'Speaker worker failed.');
    worker.onmessage = ({ data }) => {
      try {
        if (data.error) return finish(data.error);
        if (data.ready) return send();
        const turns = matchVoices(data.turns, anchors, offset, (end - cursor) / rate, count);
        for (const turn of turns) {
          const { start, end: stop, speaker } = turn;
          const length = Math.min(4 * rate, Math.floor((stop - start) * rate));
          if (!references[speaker] || length > references[speaker].length) {
            references[speaker] = { from: cursor + Math.floor(((start + stop) * rate - length) / 2), length };
          }
          result.push({ start: start + cursor / rate, end: stop + cursor / rate, speaker });
        }
        cursor = end;
        send();
      } catch (error) { finish(error.message); }
    };
    timeout();
    worker.postMessage({ count });
  });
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
