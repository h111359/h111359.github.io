import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2/dist/transformers.min.js';

env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1;

onmessage = async ({ data: { model, language, samples, ranges } }) => {
  try {
    const recognize = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-' + model, {
      device: 'wasm', dtype: 'q8',
      progress_callback(event) {
        if (event.status === 'progress') postMessage({ file: event.file, loaded: event.loaded });
      }
    });
    for (const [i, [start, end]] of ranges.entries()) {
      const audio = samples.subarray(start, end);
      const silent = !audio.some(value => Math.abs(value) > 0.0001);
      const text = silent ? '' : (await recognize(audio, { language, task: 'transcribe' })).text.trim();
      postMessage({ i, text, silent });
    }
  } catch (error) {
    postMessage({ error: String(error) });
  }
};
