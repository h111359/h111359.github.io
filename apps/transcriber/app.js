import { plan, runPool } from './pool.js';
import { rate, split, review } from './review.js';

const { file, player, language, start, stop, status, progress, output, draft, copy, save,
  feedback, report, checks } = Object.fromEntries([...document.querySelectorAll('[id]')].map(el => [el.id, el]));
let cancel;

function reset() {
  output.hidden = true;
  draft.value = status.textContent = feedback.textContent = report.textContent = '';
  checks.replaceChildren();
  start.disabled = !file.files.length;
}

file.onchange = () => {
  reset();
  if (player.src) URL.revokeObjectURL(player.src);
  player.hidden = start.disabled;
  if (!player.hidden) player.src = URL.createObjectURL(file.files[0]);
  else player.removeAttribute('src');
};
language.onchange = reset;
stop.onclick = () => cancel?.();

async function decode(recording) {
  const context = new OfflineAudioContext(1, 1, rate);
  const buffer = await context.decodeAudioData(await recording.arrayBuffer());
  const samples = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const channel = buffer.getChannelData(c);
    for (let i = 0; i < samples.length; i++) samples[i] += channel[i] / buffer.numberOfChannels;
  }
  return samples;
}

function showResults(rows, ranges) {
  output.hidden = false;
  draft.value = rows.map(row => row.text).filter(Boolean).join('\n\n');
  checks.replaceChildren();
  let flagged = 0;
  rows.forEach(({ text, silent, missing }, i) => {
    const issues = missing ? ['Untranscribed'] : review(text, language.value, silent);
    if (issues.length && !silent) flagged++;
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const seconds = ranges[i][0] / rate;
    const time = Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
    summary.textContent = time + ' · ' + (issues.join(' · ') || 'No issues flagged');
    const play = document.createElement('button');
    play.textContent = 'Play from ' + time;
    play.onclick = () => {
      player.currentTime = seconds;
      player.play().catch(() => feedback.textContent = 'Use the audio player above.');
    };
    details.append(summary, play);
    const p = document.createElement('p');
    p.textContent = text || '(no speech recognized)';
    details.append(p);
    checks.append(details);
  });
  report.textContent = flagged + ' of ' + rows.length + ' sections flagged. Flags refer to the original draft.';
}

const performanceMode = document.getElementById('performanceMode');
const cores = navigator.hardwareConcurrency || 2;
const isolated = window.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined';
function settings(sections = Infinity) {
  return plan(performanceMode.value, cores, navigator.deviceMemory || 4, isolated, sections);
}
function describe({ workers, threads }) {
  return isolated ? threads + ' CPU thread(s)' : workers + ' parallel worker(s)';
}
performanceMode.onchange = () => {
  document.getElementById('capacity').textContent = cores + ' logical CPUs reported. Up to ' +
    describe(settings()) + '. ' + (isolated ? 'One shared model.' :
      'Each worker uses a separate model copy. Short recordings use fewer workers. Choose low memory if the browser slows down.');
};
performanceMode.onchange();

async function transcribe(samples, ranges, rows) {
  const config = settings(ranges.length);
  const controller = new AbortController();
  cancel = () => controller.abort();
  status.textContent = 'Loading Whisper Small…';
  await runPool({
    ...config, samples, ranges, rows, language: language.value, signal: controller.signal,
    update(done, workers, download) {
      progress.value = done;
      status.textContent = download ?
        'Whisper Small · ' + download.file + ' · ' + Math.round(download.loaded / 1e6) + ' MB loaded' :
        describe({ ...config, workers }) + ' · ' + done + '/' + ranges.length + ' sections';
    }
  });
}
start.onclick = async () => {
  if (draft.value && !confirm('Replace the current transcript and any edits?')) return;
  reset();
  performanceMode.disabled = file.disabled = language.disabled = start.disabled = true;
  status.textContent = 'Decoding audio…';
  let rows = [], ranges;
  try {
    const samples = await decode(file.files[0]);
    if (!samples.length) throw new Error('Empty recording');
    ranges = split(samples);
    progress.max = ranges.length;
    progress.value = 0;
    progress.hidden = stop.hidden = false;
    await transcribe(samples, ranges, rows);
    status.textContent = 'Transcription complete. Review the draft before sharing.';
  } catch (error) {
    status.textContent = ranges ? 'Transcription incomplete. ' + error.message :
      'Unable to decode this file. Try an AAC-encoded M4A in a current desktop browser.';
  } finally {
    performanceMode.disabled = file.disabled = language.disabled = start.disabled = false;
    progress.hidden = stop.hidden = true;
    cancel = null;
    // Keep timestamps aligned when cancellation leaves a gap between finished sections.
    if (rows.length) showResults(Array.from(ranges, (_, i) =>
      rows[i] ?? { text: '[Untranscribed]', missing: true }), ranges);
  }
};

draft.oninput = () => feedback.textContent = '';
copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(draft.value);
    feedback.textContent = 'Copied';
  } catch {
    draft.focus();
    draft.select();
    feedback.textContent = 'Text selected. Press Ctrl+C or ⌘C.';
  }
};
save.onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([draft.value], { type: 'text/plain;charset=utf-8' }));
  link.download = file.files[0].name.replace(/\.m4a$/i, '') + '.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};
