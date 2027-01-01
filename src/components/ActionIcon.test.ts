import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ActionIcon } from "./ActionIcon";

it("keeps icon actions easy to hit with a mouse or a touch screen", async () => {
  const window = new Window();
  try {
    const sheet = new window.CSSStyleSheet();
    sheet.replaceSync(readFileSync(new URL("../styles.css", import.meta.url), "utf8"));
    const touch = [...sheet.cssRules].flatMap(rule =>
      rule instanceof window.CSSMediaRule && rule.conditionText === "(any-pointer: coarse)" ? [rule.cssRules] : [],
    );
    const button = window.document.createElement("button");
    button.innerHTML = renderToStaticMarkup(createElement(ActionIcon, { name: "Copy", label: "Copy" }));
    const link = window.document.createElement("a");
    link.setAttribute("data-compact-action", "");
    window.document.body.append(button, link);
    for (const control of [button, link]) {
      const sizes = (rules: typeof sheet.cssRules) => [...rules].flatMap(rule =>
        rule instanceof window.CSSStyleRule && control.matches(rule.selectorText)
          ? [[rule.style.getPropertyValue("min-inline-size"), rule.style.getPropertyValue("min-block-size")]]
          : [],
      );
      expect(sizes(sheet.cssRules)).toContainEqual(["2rem", "2rem"]);
      expect(touch.flatMap(sizes)).toContainEqual(["44px", "44px"]);
    }
  } finally {
    await window.happyDOM.close();
  }
});
