export const rate = 16000;

// Choose a low-energy pause near each boundary within Whisper's 30-second window.
export function split(samples) {
  const ranges = [];
  let start = 0;
  while (samples.length - start > 29 * rate) {
    let best = Infinity, end;
    for (let i = start + 21 * rate; i < start + 27 * rate; i += 800) {
      let energy = 0;
      for (let j = i - 800; j < i + 800; j++) energy += samples[j] ** 2;
      if (energy <= best) {
        best = energy;
        end = i;
      }
    }
    ranges.push([start, end]);
    start = end;
  }
  ranges.push([start, samples.length]);
  return ranges;
}

export function review(results, language, silent) {
  if (silent) return ['Silence'];
  const normalized = results.map(text => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(' '));
  const draft = normalized[0];
  const issues = [];
  if (!draft) issues.push('No words detected');
  if (new Set(normalized).size > 1) issues.push('Different wording');
  const unexpected = language === 'bulgarian' ? /\p{Script=Latin}/u : /\p{Script=Cyrillic}/u;
  if (unexpected.test(draft)) issues.push('Check alphabet');
  if (/(?:^| )((?:\S+ ){0,7}\S+)(?: \1){2}(?: |$)/u.test(draft)) issues.push('Repeated phrase');
  return issues;
}
