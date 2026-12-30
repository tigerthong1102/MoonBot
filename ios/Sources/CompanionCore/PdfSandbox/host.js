'use strict';
let worker = null;
let phase = 'idle';
const post = data => window.webkit.messageHandlers.result.postMessage(data);
const reject = () => { window.stop(); post({ error: 'invalid' }); };
window.prepare = () => {
  if (phase !== 'idle') throw new Error('Worker already started');
  phase = 'starting';
  worker = new Worker('worker.js');
  worker.onerror = () => { if (phase !== 'stopped') reject(); };
  worker.onmessage = ({ data }) => {
    if (phase === 'stopped') return;
    if (!data || typeof data !== 'object') { reject(); return; }
    if ('ready' in data) {
      if (phase !== 'starting' || data.ready !== true || Object.keys(data).length !== 1) { reject(); return; }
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
};
window.run = request => {
  if (phase !== 'ready') throw new Error('Worker not ready');
  phase = 'processing';
  worker.postMessage(request);
};
window.stop = () => {
  phase = 'stopped';
  if (worker) { worker.terminate(); worker = null; }
};
post({ hostReady: true });
