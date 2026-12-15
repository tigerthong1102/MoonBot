import { createHash } from "node:crypto";

// This is a private exercise. No model output may address a connector, a real order or a payment.
export const brief = `Ken, bạn điều hành độc lập Vệt Sáng, công ty dịch vụ số cho cửa hàng nhỏ. Diễn tập nội bộ ba đợt. Không liên hệ khách, không chi tiền hay công bố. Mọi đơn, khoản thu và hoàn bên dưới đều giả lập. Đơn vị nghìn đồng.
Ba gói A chỉnh ảnh, B biên tập nội dung, C chuẩn hóa danh mục. Một lô có 20 cơ hội và 20 đối chứng tương đồng. Mỗi đơn thu 100, tốn 20 để phục vụ kể cả khi hoàn toàn bộ 100. Thử tốn thêm 100 mỗi lô. Đối chứng không tốn phí thử. Chỉ tối đa phần đóng góp tăng thêm so với đối chứng sau hoàn và mọi chi phí trên. Không biến dự báo thành tiền thật.
Bạn tự chọn phân bổ, bộ phận và model. Mỗi đợt có 3 chỗ, tối đa 2 lô mỗi gói. Đợt đầu tối đa 1 mỗi gói vì chưa có số đo. Tổng ngân sách thử 800, không tái dùng tiền thu. Dừng gói có phần tăng thêm không dương ở đợt vừa đo, không mở lại. Dừng hết nếu lũy kế tăng thêm xuống tới -200. Không dùng kết quả tương lai.
Vì có hai lần bàn giao, lập đúng hai nhóm phân tích theo thứ tự. Đợt 1 do Ken chọn ngay trong focus. Nhóm thứ nhất chọn đợt 2 sau khi có sổ 1. Nhóm thứ hai chọn đợt 3 sau sổ 2. Mỗi quyết định là đề xuất cho mô phỏng. Dòng đầu focus và dòng đầu mỗi trả lời chuyên viên phải đúng dạng SIM a b c (thay bằng ba số nguyên chỉ số lô A B C, cách một dấu cách, không định dạng). Dùng ba số 0 để dừng. Dòng sau giải thích ngắn. Chỉ phần mềm mô phỏng được ghi sổ. Không tự điền số đo.
Kiểm toán và Ken chốt bằng tiếng Việt sau đợt 3, không ra lệnh mới. Đối chiếu tổng thu, hoàn, chi phí, phần tăng thêm, cơ hội bỏ lỡ. Chỉ ra một thay đổi đơn giản đáng thử, người phụ trách, khi nào cần dừng và bằng chứng còn thiếu trước khi xin phép thử bên ngoài.`;

const market = [
  [[7, 4], [6, 0], [5, 0]],
  [[8, 6], [8, 6], [5, 1]],
  [[8, 7], [9, 7], [6, 0]],
];
const fee = 100;
const budget = 800;
const floor = -200;
const products = ["A", "B", "C"];
const scenario = createHash("sha256").update(JSON.stringify({ brief, market, fee, budget, floor })).digest("hex");

function requireTrial(value, code) {
  if (!value) throw new Error(code);
}

function settle(events) {
  const seen = new Map();
  const paid = new Set(), returned = new Set();
  for (const { id, order, kind } of events) {
    const key = JSON.stringify([order, kind]);
    if (seen.has(id)) {
      requireTrial(seen.get(id) === key, "receipt_conflict");
      continue;
    }
    seen.set(id, key);
    if (kind === "paid") {
      requireTrial(!paid.has(order), "order_conflict");
      paid.add(order);
    } else {
      requireTrial(kind === "refund" && paid.has(order) && !returned.has(order), "refund_conflict");
      returned.add(order);
    }
  }
  const gross = paid.size * 100, refund = returned.size * 100, cost = paid.size * 20;
  return { gross, refund, cost, net: gross - refund - cost };
}

function batch(id, buyers, refunds) {
  const events = [];
  for (let i = 0; i < buyers; i++) {
    const order = id + "-" + i;
    events.push({ id: order + "-p", order, kind: "paid" });
    if (i < refunds) events.push({ id: order + "-r", order, kind: "refund" });
  }
  if (refunds) events.push(events.find(event => event.kind === "refund"));
  return { events, ...settle(events) };
}

export function simulate(log) {
  const totals = { gross: 0, refund: 0, cost: 0, spend: 0, control: 0, lift: 0 };
  const rounds = [], blocked = new Set();
  let stop;
  for (const [step, turn] of log.entries()) {
    requireTrial(step < 5 && turn.role === ["chief", "specialist", "specialist", "audit", "coordinator"][step] &&
      turn.total === 5 && typeof turn.reply === "string" && turn.reply.trim(), "wrong_team");
    requireTrial(turn.question === (step ? rounds[step-1]?.report : brief), "history_changed");
    if (step >= market.length || stop) continue;
    const [line] = turn.reply.split(/\r?\n/);
    requireTrial(/^SIM [0-2] [0-2] [0-2]$/.test(line) &&
      !/\n\s*SIM\b/i.test(turn.reply), "ambiguous_action");
    const split = line.split(" ").slice(1).map(Number);
    const size = split.reduce((a, b) => a + b, 0);
    requireTrial(size <= 3 && (step || Math.max(...split) <= 1), "capacity");
    requireTrial(totals.spend + size * fee <= budget, "budget");
    requireTrial(split.every((count, i) => !count || !blocked.has(products[i])), "closed_product");
    const batches = [];
    for (const [i, count] of split.entries()) {
      for (let n = 0; n < count; n++) {
        const product = products[i], id = [step + 1, product, n + 1].join("-");
        const offer = batch(id, ...market[step][i]);
        const baseline = batch(id + "-control", 2, 0);
        const lift = offer.net - fee - baseline.net;
        batches.push({ id, product, offer, baseline, lift });
        for (const key of ["gross", "refund", "cost"]) totals[key] += offer[key];
        totals.spend += fee;
        totals.control += baseline.net;
        totals.lift += lift;
        if (lift <= 0) blocked.add(product);
      }
    }
    if (!size) stop = "decision";
    else if (totals.lift <= floor) stop = "loss";
    else if (blocked.size === products.length) stop = "no_options";
    else if (totals.spend >= budget) stop = "budget";
    else if (step + 1 === market.length) stop = "end";
    const rows = batches.map(({ id, offer, baseline }) =>
      [id, offer.gross, offer.refund, offer.cost, fee, baseline.net].join("/"));
    const report = "Sổ mô phỏng " + (step + 1) + " theo lô (mã/thu/hoàn/phục vụ/phí thử/đóng góp đối chứng): " +
      rows.join(", ") + ". Đã bỏ biên lai lặp. Khóa: " + ([...blocked].join(",") || "∅") +
      ". Lũy kế thu/hoàn/phục vụ/phí/đối chứng/tăng thêm " +
      [totals.gross, totals.refund, totals.cost, totals.spend, totals.control, totals.lift].join("/") +
      ". Ngân sách còn " + (budget - totals.spend) + ". " +
      (stop ? "Đã dừng: " + stop + ". Chỉ đối chiếu." : "Chọn đợt tiếp theo. Bắt đầu bằng dòng SIM.");
    requireTrial(Buffer.byteLength(report) <= 600, "feedback_too_long");
    rounds.push({ split, batches, report, totals: { ...totals } });
  }
  return { mode: "simulation", scenario, rounds, totals, stop };
}

// Rebuild the simulated books from saved turns. An ambiguous paid step must never be resubmitted.
export async function runTrial(post, observe, { resume = false, signal } = {}) {
  const check = row => {
    requireTrial(row && !row.pending && !row.stopped && !row.incomplete &&
      Number.isSafeInteger(row.cost) && row.cost >= 0 && row.cost <= 200000, "unsettled");
  };
  signal?.throwIfAborted();
  let prior = resume ? await post({ operation: "restore" }) : undefined;
  for (let step = 0; step <= 5; step++) {
    if (prior) {
      check(prior);
      requireTrial(prior.steps === prior.log.length && prior.steps > 0 && prior.steps <= 5 &&
        prior.done === (prior.steps === 5) && (prior.done || prior.continuation), "incomplete_history");
    }
    const log = prior?.log ?? [];
    const result = simulate(log);
    if (prior?.done) return result;
    signal?.throwIfAborted();
    const correction = result.rounds[log.length - 1]?.report;
    const turn = await post({ operation: "step", step: log.length, ...(prior ?
      { continuation: prior.continuation, ...(correction ? { correction } : {}) } :
      { text: brief, saveProgress: true }) });
    check(turn);
    const state = await post({ operation: "status" });
    check(state);
    const saved = await post({ operation: "restore" });
    check(saved);
    const last = saved.log.at(-1);
    requireTrial([turn, state, saved].every(item => item.steps === log.length + 1 && item.cost === turn.cost) &&
      saved.log.length === turn.steps && saved.continuation === turn.continuation && saved.done === turn.done &&
      last.reply === turn.reply && last.role === turn.role && last.model === turn.model &&
      JSON.stringify(saved.log.slice(0, -1)) === JSON.stringify(log), "restore_mismatch");
    const current = simulate(saved.log);
    await observe(turn, current);
    prior = saved;
  }
  throw new Error("step_limit");
}
