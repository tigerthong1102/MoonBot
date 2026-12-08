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
    if (data.rgba) {
      // Canvas readback can stall WebKit's GPU process. Transfer bounded
      // chunks of the already verified bitmap without rendering it again.
      const pixels = data.rgba;
      delete data.rgba;
      const chunkSize = 192 * 1024;
      for (let offset = 0; offset < pixels.length; offset += chunkSize) {
        const end = Math.min(offset + chunkSize, pixels.length);
        let binary = '';
        for (let i = offset; i < end; i += 8192) {
          binary += String.fromCharCode(...pixels.subarray(i, Math.min(i + 8192, end)));
        }
        window.webkit.messageHandlers.result.postMessage({ offset, pixels: btoa(binary) });
      }
    }
    window.webkit.messageHandlers.result.postMessage(data);
  };
};
window.stop = () => { if (worker) { worker.terminate(); worker = null; } };
