'use strict';
let worker = null;
let phase = 'idle';
let startupWatch = null;
function clearStartupWatch() {
  if (startupWatch !== null) clearTimeout(startupWatch);
  startupWatch = null;
}
const post = data => window.webkit.messageHandlers.result.postMessage(data);
const reject = () => { window.stop(); post({ error: 'invalid' }); };
function startWorker() {
  const current = new Worker('worker.js');
  worker = current;
  current.onerror = () => { if (worker === current) reject(); };
  current.onmessage = ({ data }) => {
    if (worker !== current) return;
    if (!data || typeof data !== 'object') { reject(); return; }
    if ('ready' in data) {
      if (phase !== 'starting' || data.ready !== true || Object.keys(data).length !== 1) { reject(); return; }
      clearStartupWatch();
      phase = 'ready';
      post({ ready: true });
      return;
    }
    if (typeof data.error === 'string') { window.stop(); post({ error: data.error }); return; }
    if (phase !== 'processing') { reject(); return; }
    if (data.bgra) {
      // Canvas readback can stall WebKit's GPU process. Transfer bounded
      // chunks of the already verified bitmap without rendering it again.
      const pixels = data.bgra;
      delete data.bgra;
      const chunkSize = 192 * 1024;
      for (let offset = 0; offset < pixels.length; offset += chunkSize) {
        const end = Math.min(offset + chunkSize, pixels.length);
        const chunk = pixels.subarray(offset, end);
        let encoded;
        if (typeof chunk.toBase64 === 'function') {
          encoded = chunk.toBase64();
        } else {
          let binary = '';
          for (let i = 0; i < chunk.length; i += 8192) {
            binary += String.fromCharCode(...chunk.subarray(i, i + 8192));
          }
          encoded = btoa(binary);
        }
        window.webkit.messageHandlers.result.postMessage({ offset, pixels: encoded });
      }
    }
    window.webkit.messageHandlers.result.postMessage(data);
  };
}
window.prepare = () => {
  if (phase !== 'idle') throw new Error('Worker already started');
  phase = 'starting';
  startWorker();
  // WebKit can leave a worker silent during bootstrap. Replace only the empty
  // first worker, once, within the original native deadline. Never replay a PDF.
  const first = worker;
  startupWatch = setTimeout(() => {
    if (phase !== 'starting' || worker !== first) return;
    startupWatch = null;
    first.terminate();
    worker = null;
    try { startWorker(); } catch { reject(); }
  }, 30_000);
};
window.run = request => {
  if (phase !== 'ready') throw new Error('Worker not ready');
  phase = 'processing';
  worker.postMessage(request);
};
window.stop = () => {
  phase = 'stopped';
  clearStartupWatch();
  if (worker) { worker.terminate(); worker = null; }
};
post({ hostReady: true });
