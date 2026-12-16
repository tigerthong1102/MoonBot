'use strict';
let worker = null;
window.run = request => {
  if (worker) return;
  worker = new Worker('worker.js');
  worker.onerror = () => window.webkit.messageHandlers.result.postMessage({ error: 'invalid' });
  worker.onmessage = ({ data }) => {
    if (data.ready) {
      window.webkit.messageHandlers.result.postMessage({ ready: true });
      worker.postMessage(request);
      return;
    }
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
window.stop = () => { if (worker) { worker.terminate(); worker = null; } };
