export function plan(target, isolated, sections, workerLimit = Infinity) {
  if (isolated) return { workers: 1, threads: target };
  return { workers: Math.min(target, workerLimit, sections), threads: 1 };
}

export async function runPool({ workers, threads, samples, ranges, language, rows, signal, update,
  create = () => new Worker('./worker.js?v=2', { type: 'module' }) }) {
  const pool = new Set();
  const retry = [];
  let next = 0, done = 0, limit = workers, loading = false;
  try {
    await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Cancelled.')), { once: true });

      function report(download) {
        const ready = [...pool].filter(worker => worker.ready).length;
        update(done, ready, download, limit);
      }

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
        let worker;
        try {
          worker = create();
        } catch (error) {
          if (!pool.size) return reject(error);
          limit = pool.size;
          report();
          return;
        }
        pool.add(worker);
        loading = true;
        function fail(message) {
          if (!pool.delete(worker)) return;
          worker.terminate();
          if (!pool.size) return reject(new Error(message));
          if (!worker.ready) loading = false;
          limit = pool.size;
          report();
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
            if (pool.size === 1 && !done) report(data);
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
          report();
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
