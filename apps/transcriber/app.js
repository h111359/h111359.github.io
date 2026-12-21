import { voiceWorkers, identify, speakerRanges, clock, render } from './voices.js?v=8';
import { decode } from './decode.js';
import { plan, runPool } from './pool.js?v=9';
import { rate, split, review } from './review.js';

const { file, player, language, start, stop, status, progress, output, draft, copy, save,
  feedback, report, checks } = Object.fromEntries([...document.querySelectorAll('[id]')].map(el => [el.id, el]));
let cancel;

function reset() {
  output.hidden = true;
  ui.names.replaceChildren();
  ui.timestamps.onchange = ui.highlight.onchange = ui.format.onchange = null;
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
  performanceMode.onchange();
};
language.onchange = reset;
stop.onclick = () => cancel?.();

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(el => [el.id, el]));
for (let n = 2; n <= 12; n++) ui.count.add(new Option(String(n), String(n)));
ui.voices.onchange = () => {
  ui.voiceSettings.hidden = !ui.voices.checked;
  performanceMode.onchange();
};

function showResults(rows, ranges) {
  output.hidden = false;
  const labeled = ranges[0][2] !== undefined;
  ui.highlightLabel.hidden = !labeled;
  ui.names.replaceChildren();
  checks.replaceChildren();
  const names = {};
  const ids = [...new Set(ranges.map(range => range[2]))].filter(Boolean).sort((a,b) => a-b);
  const fields = [];
  function refresh() {
    ui.timestamps.disabled = ui.format.value === 'srt';
    checks.classList.toggle('color', ui.highlight.checked);
    draft.value = render(rows, names, ui.timestamps.checked, ui.format.value);
    save.textContent = 'Download .' + ui.format.value;
    feedback.textContent = '';
  }
  ui.timestamps.onchange = ui.highlight.onchange = ui.format.onchange = refresh;
  for (const id of ids) {
    const label = document.createElement('label');
    label.textContent = 'Speaker ' + id;
    const input = document.createElement('input');
    input.placeholder = 'Enter name';
    input.oninput = () => {
      names[id] = input.value.trim();
      for (const field of fields) field.options[ids.indexOf(id) + 1].text = names[id] || 'Speaker ' + id;
      refresh();
    };
    label.append(input);
    ui.names.append(label);
  }

  let flagged = 0;
  rows.forEach((row, i) => {
    const [start, end, id, overlap] = ranges[i];
    Object.assign(row, { start, end, id });
    if (row.silent && !row.text) return;
    const issues = row.missing ? ['Untranscribed'] : review(row.text, language.value, row.silent);
    if (overlap) issues.push('Overlapping voices');
    if (issues.length) flagged++;
    const turn = document.createElement('div');
    turn.className = 'turn';
    if (labeled) {
      const field = document.createElement('select');
      field.setAttribute('aria-label', 'Speaker at ' + clock(start));
      for (const n of [0, ...ids]) {
        const option = new Option(n ? 'Speaker ' + n : 'Unknown', String(n));
        field.add(option);
      }
      field.value = String(id);
      function assign() {
        row.id = Number(field.value);
        turn.toggleAttribute('data-voice', !!row.id);
        turn.style.setProperty('--h', String((row.id * 137) % 360));
      }
      assign();
      field.onchange = () => { assign(); refresh(); };
      fields.push(field);
      turn.append(field);
    }
    const play = document.createElement('button');
    play.textContent = '▶ ' + clock(start);
    play.onclick = () => {
      player.currentTime = start / rate;
      player.play().catch(() => feedback.textContent = 'Use the audio player above.');
    };
    const input = document.createElement('textarea');
    input.rows = 2;
    input.setAttribute('aria-label', 'Text at ' + clock(start));
    input.value = row.text;
    input.oninput = () => { row.text = input.value; refresh(); };
    turn.append(play, ' ' + issues.join(' · '), input);
    checks.append(turn);
  });
  report.textContent = flagged + ' sections flagged in the original draft.';
  refresh();
}

const performanceMode = document.getElementById('performanceMode');
const cores = navigator.hardwareConcurrency || 2;
const isolated = window.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined';
ui.workerLimitLabel.hidden = isolated;
for (let n = 1; n <= cores; n++) ui.workerLimit.add(new Option(String(n), String(n)));
function settings(sections = Infinity) {
  return plan(cpuTarget(), isolated, sections, Number(ui.workerLimit.value) || Infinity);
}
function cpuTarget() {
  return voiceWorkers(performanceMode.value, cores);
}
function describe({ workers, threads }) {
  return isolated ? threads + ' CPU thread(s)' : workers + ' parallel worker(s)';
}
ui.workerLimit.onchange = performanceMode.onchange = () => {
  document.getElementById('capacity').textContent = cores + ' logical CPUs reported. Up to ' +
    describe(settings()) + ' for transcription. ' +
    (ui.voices.checked ? 'Speaker detection uses up to ' + cpuTarget() + ' workers from the first batch. ' : '') +
    (isolated ? 'Whisper uses one shared model.' :
      'Each Whisper worker loads a separate model. Lower the transcription limit if memory is tight. Short recordings may use fewer workers.');
};
performanceMode.onchange();


async function transcribe(samples, ranges, rows) {
  const config = settings(ranges.length);
  const controller = new AbortController();
  cancel = () => controller.abort();
  status.textContent = 'Loading Whisper Small…';
  await runPool({
    ...config, samples, ranges, rows, language: language.value, signal: controller.signal,
    update(done, workers, download, limit) {
      progress.value = done;
      status.textContent = download ?
        'Whisper Small · ' + download.file + ' · ' + Math.round(download.loaded / 1e6) + ' MB loaded' :
        (isolated ? describe(config) : 'Whisper · ' + workers + '/' + limit + ' workers ready' +
          (limit < config.workers ? ' (reduced after worker failure)' : '')) +
        ' · ' + done + '/' + ranges.length + ' sections';
    }
  });
}
start.onclick = async () => {
  if (draft.value && !confirm('Replace the current transcript and any edits?')) return;
  reset();
  ui.voices.disabled = ui.count.disabled = ui.workerLimit.disabled = performanceMode.disabled = file.disabled = language.disabled = start.disabled = true;
  status.textContent = 'Decoding audio…';
  let rows = [], ranges;
  let stage = 'Audio decoding';
  const decoding = new AbortController();
  cancel = () => decoding.abort();
  stop.hidden = false;
  try {
    const samples = await decode(file.files[0], decoding.signal, message => {
      status.textContent = message;
    });
    decoding.signal.throwIfAborted();
    if (!samples.length) throw new Error('Empty recording');
    if (ui.voices.checked) {
      stage = 'Speaker detection';
      status.textContent = 'Loading speaker models (about 58 MB)…';
      progress.removeAttribute('value');
      progress.hidden = false;
      const turns = await identify(samples, Number(ui.count.value), decoding.signal,
        (message, completed, total) => {
          status.textContent = message;
          progress.max = total;
          progress.value = completed;
        }, cpuTarget());
      ranges = speakerRanges(samples, turns);
    } else {
      ranges = split(samples);
    }
    progress.max = ranges.length;
    progress.value = 0;
    progress.hidden = stop.hidden = false;
    await transcribe(samples, ranges, rows);
    status.textContent = 'Transcription complete. Review the draft before sharing.';
  } catch (error) {
    status.textContent = decoding.signal.aborted ? stage + ' cancelled.' :
      ranges ? 'Transcription incomplete. ' + error.message :
      stage + ' failed. ' + (error.message || String(error)) +
      (stage === 'Speaker detection' ? ' Retry with speaker recognition off to transcribe without labels.' : '');
  } finally {
    ui.voices.disabled = ui.count.disabled = ui.workerLimit.disabled = performanceMode.disabled = file.disabled = language.disabled = start.disabled = false;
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
    draft.parentElement.open = true;
    draft.focus();
    draft.select();
    feedback.textContent = 'Text selected. Press Ctrl+C or ⌘C.';
  }
};
save.onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([draft.value], { type: 'text/plain;charset=utf-8' }));
  link.download = file.files[0].name.replace(/\.m4a$/i, '') + '.' + ui.format.value;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};
