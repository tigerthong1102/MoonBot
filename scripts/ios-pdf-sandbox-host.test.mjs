import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import vm from 'node:vm';

const source = readFileSync(new URL('../ios/Sources/CompanionCore/PdfSandbox/host.js', import.meta.url), 'utf8');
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
  return { window, sent, messages, workers };
}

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
