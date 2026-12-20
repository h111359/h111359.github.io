import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2/dist/transformers.min.js';

env.allowLocalModels = false;
let recognize;

onmessage = async ({ data: { threads, i, audio, language } }) => {
  try {
    if (threads) {
      env.backends.onnx.wasm.numThreads = threads;
      recognize = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-small', {
        device: 'wasm', dtype: 'q8',
        progress_callback(event) {
          if (event.status === 'progress') postMessage({ file: event.file, loaded: event.loaded });
        }
      });
      postMessage({ ready: true });
      return;
    }
    const silent = !audio.some(value => Math.abs(value) > 0.0001);
    const text = silent ? '' : (await recognize(audio, { language, task: 'transcribe' })).text.trim();
    postMessage({ i, text, silent });
  } catch (error) {
    postMessage({ error: String(error) });
  }
};
