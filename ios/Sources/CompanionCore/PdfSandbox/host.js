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
      const canvas = document.createElement('canvas'); canvas.width = data.width; canvas.height = data.height;
      canvas.getContext('2d').putImageData(new ImageData(data.rgba, data.width, data.height), 0, 0);
      const png = canvas.toDataURL('image/png');
      if (png.length > 24 * 1024 * 1024) data = { error: 'limit' };
      else { delete data.rgba; data.png = png.slice('data:image/png;base64,'.length); }
    }
    window.webkit.messageHandlers.result.postMessage(data);
  };
};
window.stop = () => { if (worker) { worker.terminate(); worker = null; } };
