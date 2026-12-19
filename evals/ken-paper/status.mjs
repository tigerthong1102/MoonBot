import { variants } from "./company.mjs";
import { instructions } from "./owner-status.mjs";
const why = {
  owner: "Giới hạn của chủ danh mục",
  drawdown: "Đã chạm giới hạn sụt giảm",
  allocation: "Vượt giới hạn phân bổ",
  sector: "Vượt giới hạn ngành",
  spread: "Chênh lệch giá quá lớn",
  ineligible: "Chưa đạt tiêu chí mua",
  freeze: "Tạm dừng tăng vị thế",
  valuation: "Vượt giá mua tối đa",
  depth: "Thiếu thanh khoản",
  cash: "Không đủ tiền sau dự phòng",
};
const esc = (x) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const num = (x, d = 4) =>
  Number.isFinite(x) ? x.toLocaleString("vi-VN", { maximumFractionDigits: d }) : "—";
const stamp = (ms) =>
  Number.isFinite(ms) ? new Date(ms).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "—";
const usd = (x) => num(x, 2) + " USD";
const names = { ken: "Ken", twin: "Ken + Twin", council: "Ken + Council", both: "Ken + Twin + Council" };
const arm = (id) =>
  id === "benchmark"
    ? "Đối chứng"
    : names[id.split("-")[1]] + (id.startsWith("strong") ? " · Mạnh" : " · Tự chọn");
const modes = {
  note: "Ghi chú riêng",
  guidance: "Đổi định hướng",
  clear: "Bỏ định hướng",
  pause: "Dừng mua mới",
  resume: "Cho mua trở lại",
  avoid: "Chặn mua mã",
  allow: "Gỡ chặn mã",
};
const option = (id, name) => '<option value="' + esc(id) + '">' + esc(name) + "</option>";
const primary = "strong-both";

function paper(store, seed, row, index, t) {
  const key = "paper-" + row.day + ".json";
  if (!store.has(key)) return "Chưa có xác nhận từ Alpaca Paper";
  const receipt = store.get(key);
  const id = ["ken6", seed.market, row.day, t.symbol, index].join("-");
  const items = Array.isArray(receipt?.orders) ? receipt.orders.filter((r) => r.client_order_id === id) : [];
  if (items.length !== 1) return "Chưa đối chiếu được biên lai demo";
  const r = items[0];
  const filled = Number(r.filled_qty),
    price = Number(r.filled_avg_price);
  if (
    typeof r.status !== "string" ||
    !r.status.trim() ||
    !/^[0-9]+(?:\.[0-9]+)?$/.test(String(r.filled_qty)) ||
    (r.status === "partially_filled" && !(filled > 0 && filled < t.qty))
  )
    return "Biên lai demo lệch sổ";
  if (
    r.side !== t.side ||
    r.symbol !== t.symbol + (seed.market === "crypto" ? "/USD" : "") ||
    !Number.isFinite(filled) ||
    filled < 0 ||
    filled > t.qty + 1e-8 ||
    !(filled > 0 ? price > 0 && Number.isFinite(price) : r.filled_qty != null) ||
    (r.status === "filled" && (filled === 0 || Math.abs(filled - t.qty) > 1e-8))
  )
    return "Biên lai demo lệch sổ";
  return (
    "Alpaca Paper · " +
    esc(r.status) +
    " · " +
    num(filled, 8) +
    (filled ? " × " + num(price, 8) + " USD" : "")
  );
}

export function renderStatus(store, editable = false) {
  const seed = store.get("seed.json");
  const history = store.has("journal.json") ? store.get("journal.json").history : [];
  const { current, changes } = instructions(store, seed);
  const us = seed.market === "us";
  const approved = history.at(-1)?.accounts[primary];
  const ids = [primary, ...variants.filter((id) => id !== primary), "benchmark"];
  const action = (subject, title) =>
    editable ? '<button type="button" data-anchor="' + esc(subject) + '">' + esc(title) + "</button>" : "";
  const note = (c) =>
    '<div class="note"><small>' +
    stamp(c.at) +
    " · " +
    esc(modes[c.kind]) +
    " " +
    esc(c.ticker) +
    " · #" +
    (c.version + 1) +
    "</small><p>" +
    esc(c.text) +
    "</p></div>";
  const notes = (subject) =>
    changes
      .filter((c) => c.subject === subject)
      .map(note)
      .join("");
  function card(r, id, last) {
    const a = r.accounts[id],
      p = r.intents?.[id],
      ref = id === "benchmark";
    const root = r.day + "/" + id + "/";
    const fills = a.trades.filter((t) => !t.refused);
    const sides = [...new Set(fills.map((t) => t.side))];
    const rejected = a.trades.some((t) => t.refused) || a.attempts?.length;
    if (rejected) sides.push("blocked");
    if (!sides.length) sides.push("hold");
    const title = fills.length
      ? fills.map((t) => (t.side === "buy" ? "Mua " : "Bán ") + t.symbol).join(" · ")
      : rejected
        ? "Không khớp"
        : p?.action === "target"
          ? "Không đổi vị thế"
          : Object.keys(a.positions).length
            ? "Giữ vị thế"
            : "Giữ tiền mặt";
    const summary = ref
      ? "Đối chứng thụ động, tách riêng khỏi quyết định của Ken."
      : (p?.reason ?? "Không có lý do trong sổ cũ.");
    const trade = (t, i) => {
      if (t.refused) return "<p>Đã từ chối · " + esc(why[t.reason] ?? why.allocation) + "</p>";
      const subject = root + i;
      const side = t.side === "buy" ? "Mua" : "Bán";
      const qty = t.qty ? num(t.qty, 8) + " × " + num(t.price, 8) + " USD" : "Chưa khớp";
      return (
        "<section><h3>" +
        side +
        " " +
        esc(t.symbol) +
        " · " +
        qty +
        "</h3><p>" +
        esc(t.reason ?? p?.grounds?.[t.symbol] ?? summary) +
        "</p>" +
        (t.blocked
          ? "<p>" + esc(why[t.blocked]) + "</p>"
          : "<small>" +
            stamp(t.at) +
            " · Giá trị " +
            usd(t.value) +
            " · Phí " +
            num(t.fee, 6) +
            " USD · Tác động giá " +
            num(t.impact, 6) +
            " USD</small>") +
        (Number.isFinite(t.before)
          ? "<p>Số lượng " +
            num(t.before, 8) +
            " → " +
            num(t.after ?? t.before, 8) +
            " · Mục tiêu " +
            num(t.target) +
            "%</p>"
          : "") +
        (t.partial
          ? "<p>Khớp một phần · Còn " + num(t.unfilled, 8) + " · " + esc(why[t.partial]) + "</p>"
          : "") +
        (id === primary && !t.blocked ? "<p>" + paper(store, seed, r, i, t) + "</p>" : "") +
        (!ref && !t.blocked ? notes(subject) + action(subject, "Bổ sung cho " + t.symbol) : "") +
        "</section>"
      );
    };
    const subject = root + "decision";
    const evidence = ["research", "book", "close"]
      .map((k, i) => {
        const f = r.day + "_" + k + ".json";
        return store.has(f)
          ? '<a href="' + esc(f) + '">' + ["Dữ liệu", "Báo giá", "Chốt kỳ"][i] + "</a>"
          : "";
      })
      .filter(Boolean)
      .join(" · ");
    const limits = r.limits ? " · Định hướng #" + r.limits.planned + " · Giới hạn #" + r.limits.version : "";
    return (
      '<details data-arm="' +
      id +
      '" data-side="' +
      sides.join(" ") +
      '" ' +
      (last && id === primary ? "open" : "") +
      "><summary><small>" +
      esc(r.day) +
      " · " +
      arm(id) +
      "</small><strong>" +
      esc(title) +
      "</strong>" +
      usd(a.nav) +
      "</summary>" +
      "<p>" +
      esc(summary) +
      "</p><small>Quyết định " +
      stamp(p?.at ?? r.at) +
      " · Tiền mặt " +
      usd(a.cash) +
      esc(limits) +
      "</small>" +
      a.trades.map(trade).join("") +
      (a.attempts ?? []).map(trade).join("") +
      (p?.invalidation ? "<p><b>Khi nào xét lại?</b> " + esc(p.invalidation) + "</p>" : "") +
      (p?.execution ? "<p>" + esc(p.execution) + "</p>" : "") +
      "<p>" +
      evidence +
      "</p>" +
      (!ref ? notes(subject) + action(subject, "Ghi chú hoặc điều chỉnh") : "") +
      "</details>"
    );
  }
  const title = us ? "Chứng khoán Mỹ" : "Crypto";
  const keys = [...new Set(Object.values(seed.companies).flatMap((c) => c.watch))].sort();
  const preview =
    !history.length && store.has("outlook-quality.json") ? store.get("outlook-quality.json") : null;
  return `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Status · ${title}</title><style>
  :root{font:16px/1.5 system-ui;color:#162c3d;background:#f0f4f7}main{max-width:880px;margin:auto;padding:clamp(6px,2vw,24px)}
  h1,h2,h3,p{margin:10px 0}h1{font-size:clamp(24px,5vw,36px)}h2{font-size:20px}h3{font-size:16px}p{white-space:pre-wrap;overflow-wrap:anywhere}
  details,article,form{padding:clamp(13px,3vw,24px);background:white;border:1px solid #d2e0e8;border-radius:14px;margin:14px 0;overflow-wrap:anywhere}
  small{display:block;color:#52677a}strong{display:block;font-size:18px}summary{cursor:pointer;min-height:44px}section,.note{border-inline-start:3px solid #128076;padding:10px 13px;background:#f1f8f6;margin:10px 0}
  .note{background:#faf5e8;border-color:#ad6b16}a{color:#00695b}label{display:block;margin:8px 0}
  textarea,select,input,button{max-width:100%;box-sizing:border-box;font:inherit;border:1px solid #9fadb8;border-radius:9px;padding:8px;min-height:44px;color:inherit;background:white}
  textarea{width:100%}button{cursor:pointer;background:#065e53;color:white;border:none;padding:9px 16px}
  nav{display:flex;flex-wrap:wrap;gap:10px}nav label{flex:auto;min-width:0}nav select,nav input{display:block;width:100%} [hidden]{display:none!important}
  </style><main><small>KEN · MÔ PHỎNG · GIỜ VIỆT NAM</small><h1>Status · ${title}</h1>
  <p>${history.length} kỳ · Tổng giá trị ${usd(approved?.nav ?? seed.capitalUSD)} · ${current.paused ? "Đã dừng mua mới" : "Theo giới hạn của Ken"}</p>
  <small>Giá và phí khớp trong sổ mô phỏng. Chỉ dòng có biên lai Alpaca Paper thể hiện kết quả ở tài khoản demo. Không dùng tiền thật.</small>
  <article><h2>Quyết định và giới hạn</h2>${preview ? "<p>" + esc(preview.reason) + "</p><small>Trước phiên đầu · Chưa đặt lệnh</small>" : ""}
  ${!history.length && !preview ? "Đang chờ phiên đầu tiên." : ""}
  <p>${esc(current.guidance) || "Chưa đặt định hướng bổ sung."}</p><small>Giới hạn #${current.version} · Mã chặn mua mới · ${esc(current.avoid.join(", ")) || "Không có"}</small>
  ${editable ? action("portfolio", "Bổ sung hoặc điều chỉnh") : "<p>Mở <b>Status.command</b> trong thư mục danh mục trên Mac để ghi chú và điều chỉnh.</p>"}
  ${
    changes.length
      ? "<details><summary>Lịch sử điều chỉnh · " +
        changes.length +
        "</summary>" +
        changes
          .slice()
          .reverse()
          .map((c) => "<small>" + esc(c.subject) + "</small>" + note(c))
          .join("") +
        "</details>"
      : ""
  }</article>
  ${
    editable
      ? `<form id="editor" hidden method="post">
  <h2>Điều chỉnh · ${title}</h2><p id="scope"></p>
  <input name="version" type="hidden" value="${current.version}"><input name="market" type="hidden" value="${esc(seed.market)}"><input type="hidden" name="subject">
  <label>Thao tác <select name="kind">${Object.entries(modes)
    .filter(
      ([k]) =>
        !(
          (k === "clear" && !current.guidance) ||
          (k === "resume" && !current.paused) ||
          (k === "pause" && current.paused)
        ),
    )
    .map(([k, n]) => option(k, n))
    .join("")}</select></label>
  <label id="asset" hidden>Mã <select name="ticker" disabled>${keys.map((k) => option(k, k)).join("")}</select></label>
  <label>Nội dung hoặc lý do<textarea name="text" maxlength="600" required rows="4"></textarea></label>
  <p id="effect"></p><button>Lưu thay đổi</button> <button type="button" id="cancel">Hủy</button></form>`
      : ""
  }
  <details><summary>Kết nối ứng dụng giao dịch</summary><p>${us ? "Để đối chiếu vị thế và giá cổ phiếu Mỹ, ưu tiên tài khoản thử của nhà môi giới." : "Để đối chiếu số dư và lệnh, chọn sàn có tài khoản thử và hỗ trợ đúng cặp tiền."} Trong StartupBot trên máy tính, kiểm tra Plugins hoặc MCP của nhà cung cấp trước. Chỉ cấp quyền đọc giá và danh mục cần thiết. Skill có thể giúp phân tích dữ liệu đã duyệt.</p><p>Hai danh mục này chỉ mô phỏng. Kết nối không cấp quyền đặt lệnh thật. Không gửi khóa vào cuộc trò chuyện.</p></details>
  <nav><label>Phương án<select id="arm">${ids.map((id) => option(id, arm(id))).join("")}</select></label>
  <label>Hoạt động<select id="action">${[
    ["", "Tất cả"],
    ["buy", "Mua"],
    ["sell", "Bán"],
    ["hold", "Giữ"],
    ["blocked", "Bị chặn"],
  ]
    .map(([k, v]) => option(k, v))
    .join("")}</select></label>
  <label>Tìm kiếm<input id="query" type="search" placeholder="Mã, ngày hoặc lý do"></label></nav>
  <small id="count" role="status"></small>
  ${history
    .slice()
    .reverse()
    .map((r, i) => ids.map((id) => card(r, id, i === 0)).join(""))
    .join("")}
  <script>
  const get=id=>document.getElementById(id), cards=[...document.querySelectorAll("[data-arm]")];
  function filter(){let n=0;for(const c of cards){c.hidden=c.dataset.arm!==get('arm').value||!c.dataset.side.includes(get('action').value)||!c.textContent.toLowerCase().includes(get('query').value.trim().toLowerCase());if(!c.hidden)n++}get('count').textContent=n+" kỳ phù hợp"}
  for(const id of ['arm','action','query'])get(id).oninput=filter;filter();
  const f=get('editor');
  if(f){
    const kinds=f.elements.kind, ticker=f.elements.ticker;
    function edit(){const k=kinds.value;const buyOnly=['allow','avoid'].includes(k);
      get('asset').hidden=ticker.disabled=!buyOnly;
      get('effect').textContent=k==='note'?'Chỉ lưu tại đây. Ken không nhận ghi chú này.':(k==='guidance'||k==='clear')?
       'Định hướng áp dụng cho cả danh mục từ lần phân tích mới tiếp theo. Đây là gợi ý cho AI. Dùng Chặn mua hoặc Dừng mua mới để áp giới hạn bắt buộc. Nội dung định hướng sẽ được gửi cho các mô hình. Không nhập dữ liệu nhạy cảm.':
       'Áp dụng cho cả danh mục. Chặn mua có hiệu lực từ lần khớp mô phỏng tiếp theo. Gỡ chặn từ vòng phân tích mới. Không sửa lệnh cũ hoặc tự động bán.';
    }
    kinds.onchange=edit;get('cancel').onclick=()=>{f.reset();f.hidden=true};
    for(const el of document.querySelectorAll('[data-anchor]'))el.onclick=()=>{
      if(!f.hidden&&f.elements.text.value.trim()&&!confirm('Bỏ nội dung chưa lưu?'))return;
      f.reset();f.hidden=false;f.elements.subject.value=el.dataset.anchor;
      get('scope').textContent=el.dataset.anchor==="portfolio"?"Toàn danh mục":el.dataset.anchor+" · "+el.textContent;
      edit();f.scrollIntoView({block:'center'});kinds.focus();
    };
    f.onsubmit=()=>kinds.value==='note'||confirm('Áp dụng thay đổi cho cả danh mục mô phỏng này?');
  }
  </script></main></html>`;
}
