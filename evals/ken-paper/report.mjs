import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { capitalUSD, storage, variants } from "./company.mjs";
import { renderStatus } from "./status.mjs";
import { initial } from "./portfolio.mjs";
const esc = (x) =>
  String(x ?? "")
    .replaceAll("extra.origin", "lịch sử chính thức")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const num = (x, n = 2) =>
  Number.isFinite(x)
    ? x.toLocaleString("vi-VN", { minimumFractionDigits: n, maximumFractionDigits: n })
    : "—";
const labels = { ken: "Ken", twin: "Ken + Twin", council: "Ken + Council", both: "Ken + cả hai" };
const label = (id) => labels[id.split("-")[1]] ?? "Đối chứng";
const link = (url, name) => {
  try {
    const a = new URL(url);
    if (a.protocol === "https:" && !a.username && !a.password)
      return '<a rel="noreferrer noopener" href="' + esc(a.href) + '">' + esc(name) + "</a>";
  } catch {}
  return esc(name);
};
const table = (header, rows) =>
  '<div class="scroll"><table><thead><tr>' +
  header.map((h) => "<th>" + h + "</th>").join("") +
  "</tr></thead><tbody>" +
  rows.map((row) => "<tr>" + row.map((t) => "<td>" + esc(t) + "</td>").join("") + "</tr>").join("") +
  "</tbody></table></div>";
function reasoning(plan) {
  if (!plan) return "";
  return Object.entries({
    "Quyết định": plan.reason,
    "Ngắn hạn": plan.shortTerm,
    "Dài hạn": plan.longTerm,
    "Giao dịch và rủi ro": plan.execution,
    "Khi nào cần xét lại": plan.invalidation,
  })
    .filter(([, v]) => v)
    .map(([title, v]) => "<p><strong>" + title + "</strong> " + esc(v) + "</p>")
    .join("");
}
const cost = (rows) =>
  rows.some((r) => !Number.isFinite(r.apiEquivalentUSD))
    ? null
    : rows.reduce((a, r) => a + r.apiEquivalentUSD, 0);
const sum = (rows, k) => rows.reduce((a, r) => a + (r.usage?.[k] ?? 0), 0);
function businesses(store) {
  if (!store.has("companies.json")) return "";
  const opinions = Object.values(store.get("companies.json")).sort((a, b) =>
    a.ticker.localeCompare(b.ticker),
  );
  if (!opinions.length) return "";
  const amounts = (x) => (Number.isFinite(x) ? num(x / 1e6, 0) : "—");
  const body = opinions
    .map((o) => {
      const d = store.get(o.ticker + "-" + o.date + "-history.json");
      const a = o.analyst,
        b = o.review,
        v = o.valuation;
      const narrative = Object.entries({
        "Mô hình kinh doanh": a.business,
        "Nguồn gốc": a.founder,
        "Ban điều hành": a.governance,
        "Lợi thế cạnh tranh": a.moat,
        "Phân bổ vốn": a.capitalAllocation,
        "Chất lượng lợi nhuận": a.earningsQuality,
        "Chu kỳ ngành": a.industryCycle,
        "Nguy cơ bị thay thế · 1–2 năm": a.disruptionNear,
        "Nguy cơ bị thay thế · 5–10 năm": a.disruptionLong,
        "Điểm yếu của luận điểm": a.counterCase,
        "Còn thiếu": a.missing,
        "Điều kiện đánh giá lại": a.invalidate,
      })
        .map(([k, x]) => "<p><strong>" + k + "</strong>" + esc(x) + "</p>")
        .join("");
      const figures = d.years.map((r) => [
        r.end,
        amounts(r.revenue),
        amounts(r.net),
        amounts(r.cashFlow) + (r.cashFlowScope === "continuing" ? "*" : ""),
        amounts(r.capex),
        amounts(r.fcfProxy),
        amounts(r.equity),
        amounts(r.assets),
        num(r.eps),
      ]);
      const evidence = d.years
        .map(
          (r, i) => "<li>" + link(r.url, r.end + " · 10-K") + " &nbsp; " + esc(a.annual[i].finding) + "</li>",
        )
        .join("");
      const forecast = ["downside", "base", "upside"].map((k, i) => [
        ["Xấu", "Cơ sở", "Tốt"][i],
        ...a[k].map((g) => num(g, 1) + "%"),
        v.cap > 0 ? num(v.scenarios[k]) : "—",
      ]);
      const refs = Object.entries(d.filings).map(([form, r]) => link(r.url, form + " · " + r.date));
      if (o.origin) refs.push(link(o.origin.url, "Lịch sử doanh nghiệp"));
      if (d.succession) refs.push(link(d.succession, "Kế thừa pháp nhân"));
      const values = o.owner
        ? "<h3>Góc nhìn chủ doanh nghiệp</h3>" +
          Object.entries({
            "Có thể sở hữu 10 năm?": o.owner.tenYears,
            "Tiền thực thuộc về cổ đông": o.owner.ownerCash,
            "Nguy cơ mất vốn vĩnh viễn": o.owner.permanentLoss,
            "Phân bổ vốn": o.owner.capitalUse,
            "Kịch bản bất lợi": o.owner.stress,
            "Khi thị trường hoảng loạn": o.owner.panicTest,
            "Điều kiện thoát": o.owner.exit,
            "Ken kết luận": o.owner.rationale,
          })
            .map(([k, v]) => "<p><strong>" + k + "</strong>" + esc(v) + "</p>")
            .join("")
        : "";
      return (
        "<details><summary>" +
        esc(o.ticker) +
        " · " +
        esc(d.issuer) +
        " · " +
        o.history +
        " năm · " +
        (v.ceiling > 0 ? "Có ngưỡng định giá" : "Chưa đủ căn cứ mua") +
        "</summary>" +
        '<p class="note">' +
        esc(o.date) +
        " · " +
        esc(d.industry) +
        " · " +
        refs.join(" · ") +
        "</p>" +
        values +
        narrative +
        "<h3>Tài chính từng năm · triệu USD</h3>" +
        table(
          [
            "Năm",
            "Doanh thu",
            "Lãi ròng",
            "Dòng tiền HĐ",
            "Đầu tư",
            "Dòng tiền còn lại",
            "Vốn chủ",
            "Tài sản",
            "EPS · USD",
          ],
          figures,
        ) +
        '<p class="note">Theo từng bản công bố gốc, chưa quy đổi lại các kỳ chia tách. * Chỉ hoạt động liên tục. Dấu gạch ngang là thiếu hoặc không áp dụng. Dòng tiền hoạt động trừ đầu tư chỉ là chỉ báo gần đúng, không dùng để định giá ngân hàng.</p><ol>' +
        evidence +
        "</ol>" +
        "<h3>Kịch bản tăng trưởng mỗi cổ phần · giả định</h3>" +
        table(["Kịch bản", "Năm 1", "Năm 2", "Năm 3", "Năm 4", "Năm 5", "Giá trị · USD"], forecast) +
        "<p>" +
        esc(a.forecastBasis) +
        '</p><p class="note">Chiết khấu ' +
        num(o.policy.discountPct) +
        "%, tăng trưởng sau năm thứ 5 bằng 0%, biên an toàn " +
        num(o.policy.marginPct) +
        "%. " +
        (v.ceiling > 0
          ? "Ngưỡng lọc trong mô phỏng là " + num(v.ceiling) + " USD."
          : "Chưa phê duyệt định giá để mua.") +
        "</p>" +
        "<h3>Phản biện độc lập</h3>" +
        [b.objection, b.accounting, b.threat, b.valuation].map((x) => "<p>" + esc(x) + "</p>").join("") +
        "</details>"
      );
    })
    .join("");
  return (
    '<section><h2>Hồ sơ doanh nghiệp</h2><p class="note">Mở từng mã để xem lịch sử, dòng tiền, quản trị và đối thủ thay thế. AI phân tích số liệu và các đoạn trích từ hồ sơ gốc. Kịch bản là giả định thử nghiệm. Giá trị tính theo mô hình bảo thủ, không phải giá mục tiêu. Ngưỡng mua lấy mức thấp hơn giữa giá trị kịch bản xấu và giá trị cơ sở sau biên an toàn. Các số liệu tài chính theo triệu USD, trừ EPS.</p>' +
    body +
    "</section>"
  );
}
export function publish(store) {
  const s = store.get("seed.json"),
    ledger = store.has("journal.json") ? store.get("journal.json") : initial();
  assert.ok(s.capitalUSD === capitalUSD && ledger.capitalUSD === capitalUSD);
  const { books, history } = ledger;
  const rows = store.has("meter.ndjson")
    ? readFileSync(join(store.root, "meter.ndjson"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((x) => JSON.parse(x))
    : [];
  const daily = rows.filter((r) => /^\d{4}-/.test(r.day) && /^(desk|board|challenge|ceo)/.test(r.stage));
  const last = history.at(-1),
    us = s.market === "us",
    ref = us ? "SPY" : "BTC";
  const day = last?.day,
    active = last?.accounts["strong-both"] ?? books["strong-both"];
  const status = !day
    ? "Chưa mở kỳ"
    : active.stopped
      ? "Đã dừng"
      : active.frozen
        ? "Ngừng tăng vị thế"
        : us && !last.closed
          ? "Trong phiên"
          : "Đã ghi sổ";
  const selected =
    history.findLast((r) => r.review)?.intents["strong-both"] ??
    (store.has("outlook-quality.json") ? store.get("outlook-quality.json") : null);
  const since = day ? new Date(Date.parse(day) - 7 * 86400000).toISOString().slice(0, 10) : "";
  const prior = history.findLast((r) => r.day <= since);
  const marketKey = day ? day + "_research.json" : "preview-quality.json";
  const m = store.has(marketKey) ? store.get(marketKey) : null;
  const title = us ? "Cổ phiếu Mỹ" : "Crypto giao ngay";
  const week = (id) => (prior ? num(books[id].nav - prior.accounts[id].nav) : "—");
  const gain = (b) => 100 * (b.nav / capitalUSD - 1);
  const holding = (b) =>
    Object.entries(b.positions)
      .map(([k, v]) => k + " × " + num(v, us ? 0 : 8))
      .join(", ") || "Tiền mặt";
  const pnl = (id) => {
    const b = books[id];
    return [num(b.nav), num(gain(b)) + "%", week(id), num(b.maxDrawdown) + "%", holding(b)];
  };
  const comparison = ["strong", "adaptive"]
    .map((tier) => {
      const arms = variants.filter((id) => id.startsWith(tier));
      return (
        "<h3>" +
        (tier === "strong" ? "Astra High cho mọi vai trò" : "Ken phân bổ model") +
        "</h3>" +
        table(
          [
            "Phương án",
            "NAV · USD",
            "Từ đầu",
            "7 ngày · USD",
            "Sụt giảm lớn nhất",
            "Vị thế",
            "Lượt AI",
            "API ước tính · USD",
          ],
          arms.map((id) => {
            const usage = daily.filter((r) => r.id === id);
            return [label(id), ...pnl(id), usage.length, num(cost(usage), 4)];
          }),
        )
      );
    })
    .join("");
  const signalRows = Object.entries(m?.facts ?? {}).map(([k, x]) => [
    k,
    x.eligible ? "Đạt" : k === ref ? "Chuẩn" : "Chờ",
    { mixed: "Đan xen", "higher highs and lows": "Tăng", "lower highs and lows": "Giảm" }[
      x.waves?.structure
    ] ?? "Chưa rõ",
    num(x.waves?.change5),
    num(x.waves?.change20),
    num(x.returns?.[126]),
    num(x.waves?.volumeRatio),
    num(x.waves?.support, 4),
    num(x.waves?.resistance, 4),
    num(x.waves?.atrPct),
  ]);
  const details = variants
    .map((id) => {
      const plan = last?.intents?.[id];
      if (!plan) return "";
      const account = last.accounts[id];
      return (
        "<details><summary>" +
        label(id) +
        (id.startsWith("strong") ? " · Astra High" : " · Tự phân bổ") +
        "</summary>" +
        reasoning(plan) +
        "<p>Khớp mô phỏng · " +
        esc(
          account.trades
            .map((t) =>
              t.refused
                ? "Từ chối"
                : (t.side === "buy" ? "Mua " : "Bán ") +
                  num(t.qty, us ? 0 : 8) +
                  " " +
                  t.symbol +
                  " × " +
                  num(t.price, 4),
            )
            .join(", ") || "Không có",
        ) +
        "</p></details>"
      );
    })
    .join("");
  const citations = Object.values(m?.filings ?? {})
    .map((r) => link(r.url, r.issuer ?? "SEC"))
    .concat((m?.sources ?? []).flatMap((r) => r.items.map((a) => link(a.url, r.id + " · " + a.title))));
  const stamp = last?.closed ?? last?.at ?? m?.at ?? Date.parse(s.created);
  const total = cost(rows);
  const html = `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Ken · ${title}</title>
  <style>*{box-sizing:border-box}body{margin:0;background:#f2f5f7;color:#182e39;font:16px/1.55 system-ui,sans-serif}main{max-width:1110px;margin:auto;padding:28px 16px}header,section,article{padding:clamp(16px,3vw,32px);margin:16px 0;background:white;border:1px solid #d7dfe4;border-radius:16px;overflow-wrap:anywhere}header{background:#123942;color:white}h1{font-size:clamp(26px,5vw,42px);line-height:1.2;margin:14px 0}h2,h3{line-height:1.3;margin:6px 0 14px}h3{margin-top:22px;font-size:17px}small,.note{font-size:14px;color:#486471}header small{color:#bfe9df}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:12px}.grid b{display:block;font-size:24px}p{max-width:84ch}strong,a{color:#07634f}strong{display:block}details{border-top:1px solid #d8e2e7}summary{font-weight:600;padding:14px 0;cursor:pointer}li{padding:5px 0}.scroll{overflow:auto}table{width:100%;font-size:14px;font-variant-numeric:tabular-nums;border-collapse:collapse;white-space:nowrap}th,td{padding:10px;border-bottom:1px solid #dfe6eb;text-align:right}th{background:#edf5f4;color:#234a47}th:first-child,td:first-child{text-align:left;position:sticky;left:0;background:#f0f6f8}a{text-underline-offset:3px}</style>
  <main><header><small>KEN &nbsp; / &nbsp; THỬ NGHIỆM NỘI BỘ &nbsp; / &nbsp; USD GIẢ LẬP</small>
  <h1>${title}</h1><p><a href="status.html">Status · Mua, bán và lý do quyết định →</a></p><p>${status} · ${esc(new Date(stamp).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }))} giờ Việt Nam</p>
  <div class="grid"><div><small>Ken + cả hai · Astra</small><b>${num(active.nav)} USD</b></div><div><small>Lãi lỗ từ đầu</small><b>${num(active.nav - capitalUSD)} USD</b></div><div><small>Tiền mặt</small><b>${num(active.cash)} USD</b></div><div><small>Đối chứng ${ref}</small><b>${day ? num(books.benchmark.nav) + " USD" : "Chưa mua"}</b></div></div></header>
  <article><h2>${day ? "Góc nhìn gần nhất của Ken" : "Trước phiên đầu tiên"}</h2>${reasoning(selected) || "Đang chờ dữ liệu."}
  <div class="note">Mỗi phương án dùng cùng 50.000 USD giả lập. Hai thị trường có tổng vốn 100.000 USD. Số liệu trong sổ mô phỏng tách riêng khỏi lệnh trên tài khoản demo. Từ ${esc(s.start)} đến ${esc(s.end)}.</div></article>
  ${us ? businesses(store) : ""}<section><h2>So sánh hiệu quả</h2>${comparison}<p class="note">NAV đã tính phí giao dịch mô phỏng, chưa trừ AI. Lãi lỗ 7 ngày cần đủ lịch sử. Tiền nhàn rỗi hưởng 0%. Cùng giữ tiền hoặc chưa mở vị thế chưa thể chứng minh giá trị của cố vấn. ${ref} · ${esc(holding(books.benchmark))}.</p>${details}</section>
  <section><h2>Sóng và xu hướng</h2>${table(["Mã", "Bộ lọc", "Cấu trúc", "5 kỳ %", "20 kỳ %", "126 kỳ %", "KL ×", "Hỗ trợ", "Kháng cự", "ATR %"], signalRows)}
  <p class="note">Tính trên nến ngày đã đóng. Đỉnh và đáy cần hai nến xác nhận mỗi phía. Vùng 20 kỳ trước nến gần nhất, khối lượng so trung bình 20 kỳ, biên độ thực trung bình 14 kỳ. ${us ? "IEX là một sàn. Giá lịch sử đã điều chỉnh, không dùng trực tiếp để khớp." : "Coinbase USD. Sổ lệnh có thể đổi nhanh. Phí giả định 0,4% và tác động bổ sung 0,05% mỗi chiều."}</p></section>
  <section><h2>Chi phí AI</h2><p>${rows.length} lượt · ${num(sum(rows, "input"), 0)} token vào · ${num(sum(rows, "output"), 0)} token ra · ${num(total, 4)} USD tương đương API</p>
  <p class="note">Tổng gồm cả thiết lập và khảo sát trước phiên. Các bảng phương án chỉ tính lượt trong kỳ, kể cả lần lỗi. Quy đổi theo token và giá tham chiếu của model. Thuê bao Codex không cung cấp hóa đơn theo lượt.</p>
  <details><summary>Nguồn và bằng chứng</summary><p>${link(marketKey.startsWith("preview") ? "https://docs.alpaca.markets/reference/stockbars" : us ? "https://docs.alpaca.markets/docs/about-market-data-api" : "https://docs.cdp.coinbase.com/exchange/reference/exchangerestapi_getproductcandles", "Dữ liệu thị trường")} · ${link("https://developers.openai.com/api/docs/pricing", "Giá tham chiếu")}</p><ul>${citations.map((a) => "<li>" + a + "</li>").join("")}</ul></details></section>
  <section><h2>Nhật ký</h2>${table(
    ["Ngày", "Ken + cả hai", "Tiền mặt", "Đối chứng", "Lệnh khớp"],
    history
      .slice()
      .reverse()
      .map((r) => {
        const a = r.accounts["strong-both"];
        return [
          r.day,
          num(a.nav),
          num(a.cash),
          num(r.accounts.benchmark.nav),
          a.trades.filter((t) => !t.refused).length,
        ];
      }),
  )}</section></main></html>`;
  store.write("status.html", renderStatus(store));
  store.write("dashboard.html", html);
  if (day) {
    const label = day + (us && !last.closed ? "-intraday" : "");
    store.write("daily-" + label + ".html", html);
    if ((us && last.closed && new Date(day).getUTCDay() === 5) || (!us && new Date(day).getUTCDay() === 6))
      store.write("week-" + day + ".html", html);
  }
  const csv = ["day,arm,navUSD,cashUSD,cumulativeFeesUSD,returnPct,drawdownPct,matched,apiEquivalentUSD"];
  for (const row of history)
    for (const id of [...variants, "benchmark"]) {
      const b = row.accounts[id];
      csv.push(
        [
          row.day,
          id,
          b.nav,
          b.cash,
          b.fees,
          gain(b),
          b.drawdown,
          b.trades.filter((t) => !t.refused).length,
          cost(daily.filter((r) => r.id === id && r.day === row.day)),
        ].join(","),
      );
    }
  store.write("performance.csv", csv.join("\n") + "\n");
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) publish(storage(process.env.KEN_FUND));
