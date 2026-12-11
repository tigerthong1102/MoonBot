import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { checkNavigationDelivery, checkWindowsContract, fixtureSnapshot, waitForInitialFixture } from "../cua-win-qualification.mjs";

const version = { driverVersion: "0.63.3", contractVersion: "0.9.0" };
const target = { pid: 10, window_id: 103 };
const native = (name, properties = {}) => ({ name, inputSchema: { type: "object", properties } });
const shape = { type: "integer" };
const tools = [
  native("list_apps"), native("list_windows", { pid: shape, on_screen_only: { type: "boolean" } }),
  native("get_window_state", { pid: shape, window_id: shape, include_screenshot: { type: "boolean" }, tree_format: { enum: ["markdown", "elements", "both"] } }),
  native("click", { pid: shape, window_id: shape, element_token: { type: "string" }, delivery_mode: { enum: ["background", "foreground"] } }),
];

function sample() {
  return { content: [{ type: "text", text: "fixture snapshot" }], structuredContent: {
    ...target, elements_complete: true, total_element_count: 2, returned_element_count: 2,
    elements: [
      { label: "Navigate fixture", role: "Button", element_index: 1, enabled: true, element_token: "s00000001:1", depth: 1 },
      { label: "Fixture state", role: "Edit", element_index: 2, value: "Before navigation", depth: 1 },
    ],
  } };
}

test("requires the pinned Windows tool contract and rejects portable-only or ambiguous definitions", () => {
  assert.doesNotThrow(() => checkWindowsContract(version, tools));
  assert.throws(() => checkWindowsContract({ ...version, driverVersion: "0.41.3" }, tools), /binary version/);
  assert.throws(() => checkWindowsContract({ ...version, contractVersion: "0.8.0" }, tools), /contract version/);
  assert.throws(() => checkWindowsContract(version, [...tools, tools[0]]), /duplicate/);
  assert.throws(() => checkWindowsContract(version, [...tools.slice(0, 3), native("click", { target: shape })]), /click.pid/);
  const foreground = structuredClone(tools);
  foreground.at(-1).inputSchema.properties.delivery_mode.enum = ["foreground"];
  assert.throws(() => checkWindowsContract(version, foreground), /background delivery/);
});

test("accepts uniquely resolved actionable controls with fresh token and an observable value", () => {
  assert.deepEqual(fixtureSnapshot(sample(), target), { token: "s00000001:1", value: "Before navigation" });
});

test("rejects wrong-window, incomplete, degraded, stale-shaped, and ambiguous snapshots", () => {
  const badStates = [
    (response, tree) => { tree.pid++; },
    (response, tree) => { tree.window_id++; },
    (response, tree) => { tree.total_element_count++; },
    (response, tree) => { tree.degraded = true; },
    (response, tree) => { tree.elements_complete = false; },
    (response, tree) => { tree.truncated = true; },
    (response, tree) => { tree.elements[0].element_token = "s1-e1"; },
    (response, tree) => { tree.elements[0].enabled = false; },
    (response, tree) => { delete tree.elements[1].value; },
    (response, tree) => { tree.elements[1].element_index = 1; },
    (response, tree) => { delete tree.elements[0].label; },
    (response, tree) => { tree.elements[1].label = tree.elements[0].label; },
    (response) => { response.content.push({ type: "image", data: "x" }); },
  ];
  for (const modify of badStates) {
    const response = sample();
    modify(response, response.structuredContent);
    assert.throws(() => fixtureSnapshot(response, target));
  }
});

function emptyStartup() {
  const response = sample();
  Object.assign(response.structuredContent, {
    elements: [], total_element_count: 0, returned_element_count: 0,
    elements_complete: false, truncated: true, degraded: true,
  });
  return response;
}

test("waits for the initial controls and returns only the fully validated snapshot", async () => {
  const empty = emptyStartup();
  assert.throws(() => fixtureSnapshot(empty, target), /partial or degraded/);
  const responses = [empty, sample()];
  const state = await waitForInitialFixture(() => responses.shift(), target);
  assert.deepEqual(state, { value: "Before navigation", token: "s00000001:1" });
  assert.equal(responses.length, 0);
});

test("fails when the initial tree remains empty through the startup deadline", async () => {
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  try {
    let reads = 0;
    await assert.rejects(waitForInitialFixture(() => {
      reads++;
      clock.mockReturnValue(start + 8_000);
      return emptyStartup();
    }, target), /did not expose a complete initial UIA tree/);
    assert.equal(reads, 1);
  } finally {
    clock.mockRestore();
  }
});

test("fails startup immediately for wrong identities, refusal, inconsistent counts or an unexpected state", async () => {
  const cases = [
    [emptyStartup(), { pid: target.pid + 1 }],
    [emptyStartup(), { window_id: target.window_id + 1 }],
    [emptyStartup(), { refusal: "denied" }],
    [emptyStartup(), { returned_element_count: 1 }],
    [emptyStartup(), { total_element_count: 1 }],
    [emptyStartup(), { elements_complete: true }],
    [sample(), { truncated: true }],
    [sample(), { elements: [sample().structuredContent.elements[0], sample().structuredContent.elements[0]] }],
  ];
  const changed = sample();
  changed.structuredContent.elements[1].value = "After navigation";
  cases.push([changed, {}]);
  for (const [response, fields] of cases) {
    Object.assign(response.structuredContent, fields);
    let reads = 0;
    await assert.rejects(waitForInitialFixture(() => ++reads === 1 ? response : sample(), target));
    assert.equal(reads, 1);
  }
});

test("requires canonical accessibility and background delivery evidence before read-back", () => {
  const result = { structuredContent: { effect: "unverifiable", route: "accessibility", delivery: { mode: "background" } } };
  assert.doesNotThrow(() => checkNavigationDelivery(result));
  for (const mutation of [
    { route: "synthetic_events" },
    { route: undefined, path: "ax" },
    { delivery: { mode: "foreground" } },
    { effect: "refused" },
    { effect: "partial" },
  ]) {
    assert.throws(() => checkNavigationDelivery({ structuredContent: { ...result.structuredContent, ...mutation } }));
  }
});
