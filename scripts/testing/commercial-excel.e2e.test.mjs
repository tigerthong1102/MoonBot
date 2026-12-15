import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as XLSX from "xlsx";
import { ControlPlaneError } from "../../electron/control-plane-client.mjs";
import { accountServer } from "../../apps/ai-pilot/commercial/account.mjs";
import { inferenceFixture } from "../../apps/ai-pilot/commercial/inference-fixture.mjs";
import { CHROME } from "../../server/browser/cdp/testing/real-chrome.ts";
import { startService, until } from "../../server/browser/testing/real-service.ts";
import { hostTimeout } from "../../server/testing/host-timeout.ts";

it.skipIf(!CHROME)("local workbook, downloaded discrepancies, metered questions and consented analysis in the bot browser", async () => {
  const real = await startService();
  const { ai, calls, s, options } = inferenceFixture();
  const email = "a@example.test";
  const origin = "https://account.example.test";
  const issuer = {
    async startDevice() { throw new ControlPlaneError("not_found", 404); },
    requestOTP: async (value) => expect(value).toBe(email),
    async verifyOTP(value, code) {
      expect([value, code]).toEqual([email, "12345678"]);
      return { accountToken: "fixture" };
    },
    me: async () => ({ id: "a", email }),
  };
  const server = accountServer(s, { origin, accounts: "https://issuer.example.test", owners: ["a", "b"], admin: "admin" }, {}, ai, issuer);
  const target = { key: "temp:commercial-excel", session: "commercial-excel" };
  async function tool(name, args = {}) {
    const result = await real.call(target, "agent_browser_" + name, args);
    expect(result.isError, name).not.toBe(true);
    return real.text(result);
  }
  const click = (selector) => tool("click", { selector });
  const fill = (selector, text) => tool("fill", { selector, text });
  const read = (expr) => real.read(target, expr);
  const visible = (selector) => until(
    () => read('!!document.querySelector("' + selector + '")?.getClientRects().length'),
    Boolean,
  );
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const host = "127.0.0.1:" + server.address().port;
    const [handle] = server.listeners("request");
    server.removeListener("request", handle);
    server.on("request", (req, res) => {
      if (req.headers.host !== host || (req.method === "POST" && req.headers.origin !== "http://" + host)) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (req.method === "POST") req.headers.origin = origin;
      handle(req, res);
    });
    const source = XLSX.utils.book_new();
    const rows = [["Plan", "Actual", "Private"], [130, 110, "Client X"], [20, 20, "Client Y"], [50, 70, "Client Z"]];
    XLSX.utils.book_append_sheet(source, XLSX.utils.aoa_to_sheet(rows), "Private ledger");
    const file = join(real.dataDir, "only-on-device.xlsx");
    writeFileSync(file, XLSX.write(source, { bookType: "xlsx", type: "buffer" }));
    await tool("open", { url: "http://" + host + "/" });
    await fill("#sign [name=email]", email);
    await click("#submit");
    await visible("#sign [name=otp]");
    await fill("#sign [name=otp]", "12345678");
    await click("#submit");
    await visible("#work");
    const selected = s.catalog.read().plans[0].models[1];
    await tool("select", { selector: "#work [name=model]", values: [selected] });
    await tool("select", { selector: "#work [name=kind]", values: ["compare"] });
    await tool("upload", { selector: "#work [name=book]", files: [file] });
    await visible("#compareDownload");
    const preview = await read('document.querySelector("#comparePreview").textContent');
    expect(preview).toContain("2 dòng lệch");
    expect(preview).toContain("Tổng độ lệch tuyệt đối = 40");
    expect(await read('document.querySelector("#runWork").disabled')).toBe(true);
    await click("#compareDownload");
    const download = await until(
      async () => JSON.parse((await tool("status")).split("\n")[0]).downloads.find(
        (d) => d.fileName === "StartupBot-doi-chieu.xlsx" && d.state === "completed",
      ),
      Boolean,
    );
    expect(download.path.startsWith(real.dataDir)).toBe(true);
    const report = XLSX.read(readFileSync(download.path), { type: "buffer" });
    expect(XLSX.utils.sheet_to_json(report.Sheets["Dòng lệch"], { header: 1 }).slice(1))
      .toEqual([[2, 130, 110, -20], [4, 50, 70, 20]]);
    expect(calls).toHaveLength(0);
    expect(s.active("a").spent).toBe(0);
    await tool("check", { selector: "#work [name=shareSummary]" });
    for (const [index, prompt] of ["Phân tích chênh lệch.", "Tôi nên kiểm tra gì tiếp theo?"].entries()) {
      await fill("#work [name=text]", prompt);
      await click("#runWork");
      await until(() => read('document.querySelector("#workStatus").textContent'), (line) => line.includes((index + 1) + " bước"));
      await until(() => read('document.querySelector("#work [name=text]").readOnly'), (locked) => !locked);
      expect(calls).toHaveLength(index + 1);
      expect(calls[index].body.messages.at(-1).content).toBe(index ? prompt : preview + "\n\n" + prompt);
      expect(JSON.stringify(calls[index].body.messages)).not.toMatch(/Client X|only-on-device|Private ledger|130|110/);
    }
    const steps = s.all("SELECT owner,task,step FROM ai_steps ORDER BY step");
    expect(steps).toEqual([0, 1].map((step) => ({ owner: "a", task: steps[0].task, step })));
    expect(s.active("a")).toMatchObject({ spent: 8, pending: 0 });
    expect(s.active("b").spent).toBe(0);
    await click("#newWork");
    expect(await read('document.querySelector("#compareDownload").hasAttribute("href")')).toBe(false);
    options.tool = "split_changes";
    options.reply = "Đã kiểm tra chênh lệch.";
    await tool("select", { selector: "#work [name=model]", values: [selected] });
    await tool("select", { selector: "#work [name=kind]", values: ["workbook"] });
    await tool("upload", { selector: "#work [name=book]", files: [file] });
    await visible("#compareDownload");
    const question = "Các khoản tăng giảm có bù nhau không?";
    await fill("#work [name=text]", question);
    await click("#runWork");
    await visible("#analysisResult");
    await until(() => read('document.querySelector("[name=approveMetrics]").disabled'), (locked) => !locked);
    const disclosure = await read('document.querySelector("#analysisPreview").textContent');
    expect(disclosure).toContain("1 dòng tăng tổng cộng 20 · 1 dòng giảm tổng cộng 20");
    expect(disclosure).toContain("Chênh lệch ròng 0");
    expect(calls).toHaveLength(3);
    expect(calls[2].body.messages.at(-1).content).toBe(question);
    expect(await read('document.querySelector("#runWork").disabled')).toBe(true);
    expect(await read('document.querySelector("#work [name=book]").disabled')).toBe(true);
    expect(s.active("a").spent).toBe(12);
    await tool("check", { selector: "#work [name=approveMetrics]" });
    await click("#runWork");
    await until(() => read('document.querySelector("#workStatus").textContent'), (line) => line.includes("2 bước"));
    expect(calls).toHaveLength(4);
    expect(calls[3].body.messages.at(-1)).toMatchObject({ role: "tool", content: disclosure });
    expect(JSON.stringify(calls.slice(2).map((c) => c.body.messages))).not.toMatch(/Client X|only-on-device|Private ledger|130|110|200/);
    const agent = s.all("SELECT owner,task,step,role FROM ai_steps WHERE task<>? ORDER BY step", steps[0].task);
    expect(agent).toEqual(["analyst", "report"].map((role, step) => ({ owner: "a", task: agent[0].task, role, step })));
    expect(s.active("a")).toMatchObject({ spent: 16, pending: 0 });
    expect(s.active("b").spent).toBe(0);
    expect(await read('document.querySelector("#workLog").textContent')).toContain(options.reply);
    await until(() => read('document.querySelector("#newWork").disabled'), (locked) => !locked);
    await click("#newWork");
    expect(await read('document.querySelector("#analysisPreview").textContent')).toBe("");
    expect(await read('document.querySelector("[name=approveMetrics]").checked')).toBe(false);
    options.tool = "unavailable";
    await tool("select", { selector: "#work [name=model]", values: [selected] });
    await tool("select", { selector: "#work [name=kind]", values: ["workbook"] });
    await tool("upload", { selector: "#work [name=book]", files: [file] });
    await visible("#compareDownload");
    await fill("#work [name=text]", question);
    await click("#runWork");
    await until(() => read('document.querySelector("#workStatus").textContent'), (line) => line.includes("không chọn được"));
    await until(() => read('document.querySelector("#newWork").disabled'), (locked) => !locked);
    expect(await read('document.querySelector("#runWork").disabled')).toBe(true);
    expect(await read('document.querySelector("#analysisResult").hidden')).toBe(true);
    expect(calls).toHaveLength(5);
    expect(calls.map(call => call.body.model)).toEqual(Array(5).fill(selected));
    expect(s.active("a")).toMatchObject({ spent: 20, pending: 0 });
  } finally {
    server.close();
    server.closeAllConnections();
    s.db.close();
    await real.close();
  }
}, hostTimeout(120_000));
