// Classic worker for the Emscripten global Module. No recording data is sent to the model host.
const base = 'https://huggingface.co/Transcripta/sherpa-onnx-speaker-diarization-wasm/resolve/e978abbb67d995f48e26a9950db4025e297574d5/';
const main = 'sherpa-onnx-wasm-main-speaker-diarization';
var Module;

async function asset(name) {
  let cache;
  try { cache = await caches.open('transcriber-sherpa-v1'); } catch { /* Private browsing */ }
  const url = base + name;
  const cached = await cache?.match(url);
  if (cached) return cached.arrayBuffer();
  const response = await fetch(url, { credentials: 'omit' });
  if (!response.ok) throw new Error('Model download failed (' + response.status + ')');
  if (cache) await cache.put(url, response.clone()).catch(() => {});
  return response.arrayBuffer();
}

async function initialize() {
  const [api, runtime, wasmBinary, data] = await Promise.all([
    asset('sherpa-onnx-speaker-diarization.js'), asset(main + '.js'),
    asset(main + '.wasm'), asset(main + '.data')
  ]);
  await new Promise((resolve, reject) => {
    Module = {
      wasmBinary, getPreloadedPackage: () => data,
      locateFile: path => base + path,
      onRuntimeInitialized: resolve, onAbort: reject
    };
    for (const script of [api, runtime]) {
      const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
      try { importScripts(url); } finally { URL.revokeObjectURL(url); }
    }
  });
}

onmessage = async ({ data: { samples, count } }) => {
  try {
    await initialize();
    postMessage({ analyzing: true });
    const detector = createOfflineSpeakerDiarization(Module, {
      segmentation: { pyannote: { model: './segmentation.onnx', windowShiftRatio: 0.5 } },
      embedding: { model: './embedding.onnx' },
      clustering: { numClusters: count || -1, threshold: 0.7 },
      minDurationOn: 0.3, minDurationOff: 0.5
    });
    const audio = samples instanceof Int16Array
      ? Float32Array.from(samples, value => value / 32768) : samples;
    const turns = detector.process(audio);
    detector.free();
    postMessage({ turns });
  } catch (error) {
    postMessage({ error: String(error) });
  }
};
