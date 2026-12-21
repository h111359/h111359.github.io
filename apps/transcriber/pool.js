export function plan(mode, cores, memory, isolated, sections, longRecording = false) {
  const target = mode === 'low' ? 1 : mode === 'full' ? cores : Math.ceil(cores * 0.8);
  if (isolated) return { workers: 1, threads: target };
  // Each standalone worker holds its own model and inference buffers.
  const limit = mode === 'auto' ? Math.min(longRecording ? 2 : 4, Math.max(1, Math.floor(memory / 2))) : 8;
  return { workers: Math.min(target, limit, sections), threads: 1 };
}

export async function runPool({ workers, threads, samples, ranges, language, rows, signal, update,
  create = () => new Worker('./worker.js?v=2', { type: 'module' }) }) {
  const pool = new Set();
  const retry = [];
  let next = 0, done = 0, limit = workers, loading = false;
  try {
    await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Cancelled.')), { once: true });

      function assign(worker) {
        if (!retry.length && next === ranges.length) return;
        const i = retry.pop() ?? next++;
        const [start, end] = ranges[i];
        const audio = samples instanceof Int16Array
          ? Float32Array.from(samples.subarray(start, end), value => value / 32768)
          : samples.slice(start, end);
        worker.job = i;
        worker.postMessage({ i, audio, language }, [audio.buffer]);
      }

      // Warm the model cache first and stagger allocations while earlier workers transcribe.
      function grow() {
        if (loading || pool.size >= limit || next === ranges.length) return;
        const worker = create();
        pool.add(worker);
        loading = true;
        function fail(message) {
          if (!pool.delete(worker)) return;
          worker.terminate();
          if (!pool.size) return reject(new Error(message));
          limit = pool.size;
          if (worker.job != null) retry.push(worker.job);
          for (const other of pool) {
            if (other.ready && other.job == null) assign(other);
          }
        }
        worker.onerror = () => fail('Worker failed. Check your connection or try low memory mode.');
        worker.onmessage = ({ data }) => {
          if (!pool.has(worker)) return;
          if (data.error) return fail(data.error);
          if (data.file) {
            if (pool.size === 1 && !done) update(done, pool.size, data);
            return;
          }
          if (data.ready) {
            loading = false;
            worker.ready = true;
          } else {
            rows[data.i] = data;
            worker.job = null;
            done++;
          }
          update(done, pool.size);
          if (done === ranges.length) return resolve();
          assign(worker);
          grow();
        };
        worker.postMessage({ threads });
      }
      grow();
    });
  } finally {
    for (const worker of pool) worker.terminate();
    pool.clear();
  }
}
