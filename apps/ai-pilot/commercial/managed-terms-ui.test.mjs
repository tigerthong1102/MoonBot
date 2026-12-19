import { Window } from "happy-dom";
import assert from "node:assert/strict";
import test from "node:test";
import { renderManagedTerms } from "./managed-terms-ui.js";

for (const language of ["en", "vi"]) {
  test("AI terms require an intentional choice and never carry over after refresh · " + language, async (t) => {
    const win = new Window();
    t.after(() => win.close());
    const box = win.document.createElement("section");
    win.document.body.append(box);
    const receipts = [];
    const options = {
      t: (vi, en) => language === "vi" ? vi : en, box,
      node(parent, tag, text) {
        const e = win.document.createElement(tag);
        e.textContent = text;
        parent.append(e);
        return e;
      },
      terms: { accepted: false, revision: "current" },
      models: ["openai/gpt-4.1-mini", "../invalid"],
      accept: async (event) => receipts.push(event),
      notify: assert.fail,
    };
    renderManagedTerms(options);
    assert.equal(box.querySelector("a").href, "https://startupbot.ai/" + language + "/terms/#managed-ai");
    assert.equal(box.querySelectorAll("details a").length, 1);
    assert.ok(box.querySelector('a[href$="#terms-of-service"]'));
    assert.match(box.querySelector("small").textContent, /current/);
    for (const link of box.querySelectorAll("a")) assert.equal(link.rel, "noopener noreferrer");
    const button = box.querySelector("button"), checkbox = box.querySelector("input");
    assert.equal(checkbox.checked, false);
    assert.equal(button.disabled, true);
    await button.onclick();
    assert.equal(receipts.length, 0);
    checkbox.click();
    assert.equal(button.disabled, false);
    await Promise.all([button.onclick(), button.onclick()]);
    assert.deepEqual(receipts, [{ agree: true, revision: "current", language }]);
    renderManagedTerms(options);
    assert.equal(box.querySelector("input").checked, false);
    await button.onclick();
    assert.equal(receipts.length, 1);
    renderManagedTerms({ ...options, terms: { accepted: true } });
    assert.equal(box.querySelector("button"), null);
    assert.ok(box.querySelector("a"));
    renderManagedTerms({ ...options, terms: undefined });
    assert.equal(box.hidden, true);
  });
}
