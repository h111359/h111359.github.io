import { rate } from './review.js';

const vendor = new URL('../video-tool/vendor/ffmpeg/', import.meta.url);

async function loadDecoder() {
  if (window.FFmpegWASM) return;
  await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('ffmpeg.js', vendor);
    script.onload = resolve;
    script.onerror = () => {
      script.remove();
      reject(new Error('Could not load the local FFmpeg decoder. Reload the page and try again.'));
    };
    document.head.append(script);
  });
}

async function decodeBatches(recording, signal, update) {
  update('Loading local FFmpeg decoder…');
  await loadDecoder();
  signal.throwIfAborted();
  const engine = new window.FFmpegWASM.FFmpeg();
  const stop = () => engine.terminate();
  signal.addEventListener('abort', stop, { once: true });
  let diagnostic = '';
  engine.on('log', ({ message }) => {
    if (/invalid|error|failed|not found|unsupported/i.test(message)) diagnostic = message;
  });
  try {
    await engine.load({
      coreURL: new URL('ffmpeg-core.js', vendor).href,
      wasmURL: new URL('ffmpeg-core.wasm', vendor).href
    });
    await engine.writeFile('input.m4a', new Uint8Array(await recording.arrayBuffer()));
    // Seek in the compressed input. Keep only mono 16-bit PCM, never a full
    // source-rate AudioBuffer. Split on pauses after joining so batch cuts are invisible.
    const seconds = 300;
    const blocks = [];
    let length = 0;
    for (let start = 0; ; start += seconds) {
      signal.throwIfAborted();
      update('Decoding audio · ' + start / 60 + ' min processed');
      const code = await engine.exec(['-hide_banner', '-loglevel', 'error', '-ss', String(start),
        '-i', 'input.m4a', '-map', '0:a:0', '-t', String(seconds), '-ac', '1',
        '-ar', String(rate), '-f', 's16le', 'audio.pcm']);
      if (code !== 0) throw new Error(diagnostic || 'FFmpeg could not read the audio track.');
      const bytes = await engine.readFile('audio.pcm');
      await engine.deleteFile('audio.pcm');
      const block = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
      blocks.push(block);
      length += block.length;
      if (block.length < seconds * rate - 1) break;
    }
    const result = new Int16Array(length);
    let offset = 0;
    for (const block of blocks) {
      result.set(block, offset);
      offset += block.length;
    }
    return result;
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

export async function decode(recording, signal, update) {
  if (recording.size < 32 * 1024 * 1024) {
    try {
      const context = new OfflineAudioContext(1, 1, rate);
      const buffer = await context.decodeAudioData(await recording.arrayBuffer());
      if (buffer.length) {
        const samples = new Float32Array(buffer.length);
        for (let c = 0; c < buffer.numberOfChannels; c++) {
          const channel = buffer.getChannelData(c);
          for (let i = 0; i < samples.length; i++) samples[i] += channel[i] / buffer.numberOfChannels;
        }
        return samples;
      }
    } catch (error) {
      console.warn('Browser decoding failed. Retrying locally with FFmpeg.', error);
    }
  }
  signal.throwIfAborted();
  return decodeBatches(recording, signal, update);
}
