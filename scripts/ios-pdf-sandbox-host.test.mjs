import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import vm from 'node:vm';

const source = readFileSync(new URL('../ios/Sources/CompanionCore/PdfSandbox/host.js', import.meta.url), 'utf8');
const workerSource = readFileSync(new URL('../ios/Sources/CompanionCore/PdfSandbox/worker.js', import.meta.url), 'utf8');

async function bootWorker(read) {
  const requests = [], imports = [], messages = [];
  const context = {
    self: {},
    fetch(url, options) {
      requests.push([url, options.credentials, options.redirect]);
      return read();
    },
    importScripts(script) {
      imports.push([script, context.Module.wasmBinary]);
      context.Module._FPDF_InitLibrary = () => {};
      context.Module.onRuntimeInitialized();
    },
    postMessage(data) { messages.push(JSON.parse(JSON.stringify(data))); },
  };
  vm.runInNewContext(workerSource, context);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, [['startupbotpdf://bundle/pdfium.wasm', 'omit', 'error']]);
  return { imports, messages };
}

test('PDFium receives the bundled binary once before it reports ready', async () => {
  const bytes = new ArrayBuffer(8);
  const { imports, messages } = await bootWorker(async () => ({ ok: true, arrayBuffer: async () => bytes }));
  assert.deepEqual(imports, [['pdfium.js', bytes]]);
  assert.deepEqual(messages, [{ ready: true }]);
});

test('missing, empty or unreadable PDFium fails before dispatch without a second fetch', async () => {
  for (const read of [
    async () => ({ ok: false }),
    async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) }),
    async () => { throw new Error('missing asset'); },
    async () => ({ ok: true, arrayBuffer: async () => { throw new Error('read failed'); } }),
  ]) {
    const { imports, messages } = await bootWorker(read);
    assert.deepEqual(imports, []);
    assert.deepEqual(messages, [{ error: 'invalid' }]);
  }
});

function setup() {
  const sent = [], messages = [], workers = [];
  class Worker {
    constructor(script) { assert.equal(script, 'worker.js'); workers.push(this); }
    postMessage(request) { sent.push(request); }
    terminate() { this.terminated = true; }
    emit(data) { this.onmessage({ data }); }
  }
  const window = { webkit: { messageHandlers: { result: { postMessage: data => messages.push(JSON.parse(JSON.stringify(data))) } } } };
  vm.runInNewContext(source, { window, Worker, btoa });
  assert.deepEqual(messages.splice(0), [{ hostReady: true }]);
  assert.equal(workers.length, 0);
  assert.deepEqual(sent, []);
  return { window, sent, messages, workers };
}

test('the host is ready without a navigation finish event and can be discarded before starting any worker', () => {
  const {window, workers, messages, sent} = setup();
  window.stop();
  assert.throws(() => window.prepare());
  assert.deepEqual([workers, messages, sent], [[], [], []]);
});

test('trusted worker startup sends no PDF until Swift starts the processing phase', () => {
  const { window, sent, messages, workers } = setup();
  assert.throws(() => window.run({ pdf: 'sample', page: null }));
  window.prepare();
  assert.equal(workers.length, 1);
  assert.throws(() => window.prepare());
  assert.throws(() => window.run({ pdf: 'sample', page: null }));
  assert.deepEqual(sent, []);
  workers[0].emit({ ready: true });
  assert.deepEqual(messages, [{ ready: true }]);
  assert.deepEqual(sent, []);
  const request = { pdf: 'sample', page: null };
  window.run(request);
  assert.deepEqual(sent, [request]);
  assert.throws(() => window.run(request));
  workers[0].emit({ count: 1 });
  assert.deepEqual(messages, [{ ready: true }, { count: 1 }]);
});

test('stop is one-shot and ignores a late ready or result after cancellation', () => {
  const { window, sent, messages, workers } = setup();
  window.prepare();
  window.stop();
  window.stop();
  assert.equal(workers[0].terminated, true);
  workers[0].emit({ ready: true });
  workers[0].emit({ count: 1 });
  assert.deepEqual(messages, []);
  assert.deepEqual(sent, []);
  assert.throws(() => window.prepare());
  assert.throws(() => window.run({ pdf: 'sample', page: null }));
});

test('malformed ready and pre-dispatch results fail closed', () => {
  for (const payload of [{ ready: 1 }, { ready: true, count: 1 }, { count: 1 }, { bgra: new Uint8Array(4) }, null]) {
    const { window, sent, messages, workers } = setup();
    window.prepare();
    workers[0].emit(payload);
    assert.equal(workers[0].terminated, true);
    assert.deepEqual(messages, [{ error: 'invalid' }]);
    assert.deepEqual(sent, []);
    assert.throws(() => window.run({ pdf: 'sample', page: null }));
  }
});

test('a second ready cannot rearm a parser or accept another payload', () => {
  const { window, sent, messages, workers } = setup();
  window.prepare();
  workers[0].emit({ ready: true });
  window.run({ pdf: 'sample', page: null });
  workers[0].emit({ ready: true });
  assert.equal(workers[0].terminated, true);
  assert.deepEqual(messages, [{ ready: true }, { error: 'invalid' }]);
  assert.equal(sent.length, 1);
  assert.throws(() => window.run({ pdf: 'sample2', page: null }));
});

test('startup abort stops worker without dispatching a PDF', () => {
  const { window, sent, messages, workers } = setup();
  window.prepare();
  workers[0].emit({ error: 'limit' });
  assert.equal(workers[0].terminated, true);
  assert.deepEqual(messages, [{ error: 'limit' }]);
  assert.deepEqual(sent, []);
});
