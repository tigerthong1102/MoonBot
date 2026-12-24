// Playwright helper for a fresh, isolated context. No email or key is submitted.
import assert from "node:assert/strict";

export async function checkSignIn(browser, { origin, width, locale, touch }) {
  const context = await browser.newContext({
    viewport: { width, height: 850 }, locale, hasTouch: touch,
    colorScheme: touch ? "dark" : "light",
  });
  try {
    await context.addInitScript(lang => localStorage.setItem("omb-language", lang), locale.split("-")[0]);
    const page = await context.newPage();
    const writes = [];
    await page.route("**/*", route => {
      const method = route.request().method();
      if (method === "GET" || method === "HEAD") return route.continue();
      writes.push(method);
      return route.abort();
    });
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    const draft = page.locator('textarea[aria-label*="Ken"]').first();
    const modal = page.locator("dialog[open]");
    const preview = page.locator("[data-guest-model]:visible");
    await draft.waitFor();
    if (width < 1024) assert.equal(await preview.count(), 0);
    else {
      await preview.waitFor();
      assert.equal(await preview.count(), 1);
      assert.match(await preview.innerText(), /^GPT-\d+(?:\.\d+)? Astra$/);
      const rect = await preview.boundingBox();
      assert(rect && rect.x >= 0 && rect.x + rect.width <= width);
    }
    await draft.click();
    assert.equal(await page.title(), "Build Your AI Team");
    assert.equal(await modal.count(), 0);
    await draft.fill("Do not send this.");
    const email = modal.locator('input[type="email"]');
    await email.fill("customer.2026@example.com");
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await modal.locator("[data-provider]").count(), 9);
    const metrics = await email.evaluate(input => {
      const submit = input.form.querySelector("button[type=submit]");
      const a = input.getBoundingClientRect(), b = submit.getBoundingClientRect();
      const dialog = input.closest("dialog");
      return {
        width: a.width, height: Math.min(a.height,b.height), stacked: b.top >= a.bottom,
        clipped: input.scrollWidth > input.clientWidth + 1 || dialog.scrollWidth > dialog.clientWidth + 1 ||
          b.right > innerWidth + 1 || a.right > innerWidth + 1 || a.left < 0 || b.left < 0
      };
    });
    assert(!metrics.clipped && metrics.height >= 44);
    if (width < 640) assert(metrics.stacked);
    else assert(metrics.width >= 330);
    for (const id of ["openai", "grok", "anthropic", "gemini"]) {
      await modal.locator(`[data-provider="${id}"]`).click();
      const key = modal.locator('input[name="apiKey"]');
      assert.equal(await key.count(), 0);
      assert.equal(await modal.locator("[data-plan]").getAttribute("data-plan"), id);
      assert(await modal.evaluate(d => d.scrollWidth <= d.clientWidth + 1));
      await modal.locator("[data-api-choice]").click();
      assert.equal(await key.getAttribute("type"), "password");
      await modal.locator("form button[type=button]").last().click();
    }
    await page.keyboard.press("Escape");
    await modal.waitFor({state:"hidden"});
    assert.equal(await draft.inputValue(),"Do not send this.");
    await page.locator("[data-composer-send]").click();
    await email.waitFor();
    assert.equal(await page.title(), "Build Your AI Team");
    assert.deepEqual(writes, []);
    return metrics;
  } finally {
    await context.close();
  }
}
