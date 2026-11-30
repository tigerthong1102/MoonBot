// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { installTwinPairing } from "../cloudflare/control-plane/inbox/public/twin-pairing.js";

const el = (id) => document.getElementById(id);
const owner = "inbox-owner";
const pair = { id: "pair-a", owner, fingerprint: "fingerprint-a", expires: 60_000 };
const other = { ...pair, id: "pair-b", fingerprint: "fingerprint-b" };
const listing = (...pairings) => ({ owner, now: 0, pairings });
const flush = () => new Promise(setImmediate);

function mount(api) {
  document.body.innerHTML = `
    <details id="twin-pairing">
      <summary>Verify a temporary desktop key</summary>
      <form id="twin-pair-form"><input name="ticket" required></form>
      <div id="twin-pair-review" hidden>
        <output id="twin-pair-fingerprint"></output>
        <button id="twin-pair-confirm">Fingerprints match</button>
      </div>
      <p id="twin-pair-status"></p>
      <ul id="twin-pair-active"></ul>
    </details>`;
  installTwinPairing({ api, me: () => ({ id: owner }), t: (key) => key, el });
  document.querySelector("summary").click();
}

function enterCode(code) {
  const input = el("twin-pair-form").elements.ticket;
  input.value = code;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

afterEach(() => {
  document.querySelector("details[open] summary")?.click();
  document.body.replaceChildren();
});

it("keeps a revoked pairing out of the list when a focus refresh resolves late", async () => {
  const revocation = Promise.withResolvers();
  const focusRefresh = Promise.withResolvers();
  const revocationRefresh = Promise.withResolvers();
  const api = vi.fn()
    .mockResolvedValueOnce(listing(pair, other))
    .mockReturnValueOnce(revocation.promise)
    .mockReturnValueOnce(focusRefresh.promise)
    .mockReturnValueOnce(revocationRefresh.promise);
  mount(api);
  await flush();
  el("twin-pair-active").querySelector("button").click();
  window.dispatchEvent(new Event("focus"));
  expect(api.mock.calls).toEqual([
    ["twin-pairing"],
    ["twin-pairing", { action: "revoke", id: pair.id, owner }],
    ["twin-pairing"],
  ]);

  revocation.resolve({ id: pair.id, revoked: true });
  await flush();
  revocationRefresh.resolve(listing(other));
  await flush();
  focusRefresh.resolve(listing(pair, other));
  await flush();

  expect(el("twin-pair-status").textContent).toBe("personalInbox.pairRevoked");
  expect(Array.from(el("twin-pair-active").querySelectorAll("code"), (node) => node.textContent))
    .toEqual([other.fingerprint]);
});

it("discards both the visible review and a pending inspection when the code changes", async () => {
  const pending = Promise.withResolvers();
  const api = vi.fn()
    .mockResolvedValueOnce(listing())
    .mockResolvedValueOnce(pair)
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(other)
    .mockResolvedValueOnce({ id: other.id, paired: true })
    .mockResolvedValueOnce(listing(other));
  mount(api);
  const form = el("twin-pair-form");
  const confirm = el("twin-pair-confirm");

  enterCode(pair.id);
  form.requestSubmit();
  await flush();
  expect(el("twin-pair-fingerprint").textContent).toBe(pair.fingerprint);
  enterCode(other.id);
  expect(el("twin-pair-review").hidden).toBe(true);
  confirm.click();
  expect(api).toHaveBeenCalledTimes(2);

  enterCode(pair.id);
  form.requestSubmit();
  enterCode(other.id);
  pending.resolve(pair);
  await flush();
  expect(el("twin-pair-review").hidden).toBe(true);
  expect(el("twin-pair-fingerprint").textContent).toBe("");
  confirm.click();
  expect(api).toHaveBeenCalledTimes(3);

  form.requestSubmit();
  await flush();
  expect(el("twin-pair-review").hidden).toBe(false);
  expect(el("twin-pair-fingerprint").textContent).toBe(other.fingerprint);
  confirm.click();
  expect(api).toHaveBeenNthCalledWith(5, "twin-pairing", {
    action: "confirm", id: other.id, fingerprint: other.fingerprint, owner,
  });
  await flush();
});
