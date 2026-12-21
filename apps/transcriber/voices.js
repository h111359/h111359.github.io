import { rate, split } from './review.js';

export function identify(samples, count, signal, update) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('./voices-worker.js');
    let timer;
    function finish(error, turns) {
      clearInterval(timer);
      worker.terminate();
      signal.removeEventListener('abort', abort);
      if (error) reject(new Error(error));
      else resolve(turns);
    }
    const abort = () => finish('Cancelled.');
    signal.addEventListener('abort', abort, { once: true });
    worker.onerror = event => finish(event.message || 'Speaker worker failed.');
    worker.onmessage = ({ data }) => {
      if (data.analyzing) {
        const started = Date.now();
        const tick = () => update('Identifying speakers · ' +
          clock((Date.now() - started) * rate / 1000) + ' elapsed');
        tick();
        timer = setInterval(tick, 1000);
      }
      else if (data.error) finish(data.error);
      else if (!data.turns?.length) finish('No voices detected.');
      else finish(null, data.turns);
    };
    try {
      worker.postMessage({ samples, count });
    } catch (error) {
      finish(error.message);
    }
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
