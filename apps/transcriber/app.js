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
  rows.forEach(({ text, silent }, i) => {
    const issues = review(text, language.value, silent);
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

async function transcribe(samples, ranges, rows) {
  const label = 'Whisper Small';
  status.textContent = label + ' · Loading…';
  const worker = new Worker('./worker.js', { type: 'module' });
  try {
    await new Promise((resolve, reject) => {
      cancel = () => reject(new Error('Cancelled.'));
      worker.onerror = () => reject(new Error('Cannot load the recognition worker. Check your connection and browser support.'));
      worker.onmessage = ({ data }) => {
        if (data.error) return reject(new Error(data.error));
        if (data.file) {
          status.textContent = label + ' · ' + data.file + ' · ' + Math.round(data.loaded / 1e6) + ' MB loaded';
          return;
        }
        const { i, text, silent } = data;
        rows.push({ text, silent });
        progress.value = i + 1;
        status.textContent = label + ' · ' + (i + 1) + '/' + ranges.length + ' sections';
        if (i + 1 === ranges.length) resolve();
      };
      worker.postMessage({ language: language.value, samples, ranges }, [samples.buffer]);
    });
  } finally {
    worker.terminate();
    cancel = null;
  }
}

start.onclick = async () => {
  if (draft.value && !confirm('Replace the current transcript and any edits?')) return;
  reset();
  file.disabled = language.disabled = start.disabled = true;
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
    file.disabled = language.disabled = start.disabled = false;
    progress.hidden = stop.hidden = true;
    if (rows.length) showResults(rows, ranges);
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
