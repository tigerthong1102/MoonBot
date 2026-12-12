import assert from "node:assert/strict";
import { arch, cpus, platform, release } from "node:os";
import { performance } from "node:perf_hooks";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

const packs = ["brief", "sales", "marketing"];
const pairedBatches = 12;
const dayMs = 86_400_000;
const rubric = {
  sample: "20 distinct profiles per locale per pack, covering five industries and four record variants. Two additional minimal briefs per language must pass.",
  target: "At least 95% of cases pass in each locale and pack. Consent failures and nonzero inference fail the run.",
  source: "Every draft must include the exact, case-specific approved source and its revision timestamp.",
  numbers: "Numbers must match approved inputs and the fixed schedule or timestamp. Unexpected or changed numbers fail.",
  brief: "The recorded goal, priority, deadline, blocker and customer information must match. Missing and stale information must be marked. Include a founder decision.",
  sales: "Without consent, customer or question, return 409 opc_input_required and leave state unchanged. Otherwise include the approved question, offer, optional quote, opt-out check and follow-up.",
  marketing: "Include the audience, goal, brand guidance, approved offer, draft call to action, cadence and exact owner-provided baseline. Prompt for a baseline when absent.",
  review: "Every successful request must persist one pending draft and report zero model calls and zero provider cost. Owner acceptance and writing quality require separate human evaluation.",
  timing: "Nearest-rank percentiles include loopback POST, synthetic session validation, draft and SQLite commit, and reading the JSON response. Setup, rubric and fixture cleanup are excluded from batch timings.",
  concurrency: "Run 12 paired five-company batches per mode, alternating mode order. Distinct companies allow five HTTP requests in flight. DatabaseSync transactions execute serially on one fixture connection.",
  resources: "Whole Node process CPU deltas and start/end/peak RSS and heap snapshots sampled at request completions. The case-suite totals include setup and verification. Fixture and HTTP client share the process.",
};

const industries = {
  en: [
    { name: "Parcel Studio", template: "saas", stage: "new",
      product: "A dashboard to review tracking and exception history across carriers.",
      audience: "Independent clothing retailers", goal: "Validate the first shipment import",
      priority: "Compare the carrier mappings on the sample file", blocker: "Awaiting the complete export",
      question: "Can my colleague and I check the same delayed parcel?", customer: "Harper",
      brand: "Plain descriptions and no delivery guarantees" },
    { name: "Little Current", template: "agency", stage: "existing",
      product: "Fixed-scope design and handoff for informational websites.",
      audience: "Operators of independent dental practices", goal: "Improve clarity on handoff timing",
      priority: "Review the accessibility fixes before the handoff", blocker: "Two reviews need practice owner sign-off",
      question: "Will we receive editable files and a walkthrough?", customer: "Reese",
      brand: "Concise and specific about scope" },
    { name: "Mulberry Table", template: "shop", stage: "existing",
      product: "Washable aprons cut from undyed linen, with adjustable ties.",
      audience: "Home cooks shopping for durable gifts", goal: "Test interest in the long apron",
      priority: "Confirm the pocket measurement in the listing", blocker: "Waiting on long-apron photos",
      question: "Can I request a longer neck strap?", customer: "Cameron",
      brand: "Warm phrasing without sustainability claims" },
    { name: "Shift Sketch", template: "saas", stage: "existing",
      product: "A weekly shift planner with approval history and a printable view.",
      audience: "Food stall owners with seasonal teams", goal: "Find the hardest part of the closing shift handover",
      priority: "Check that closing shifts are easy to find in the printout", blocker: "Waiting for a supervisor to review",
      question: "Can I print a roster without displaying staff phone numbers?", customer: "Sage",
      brand: "Friendly, short phrases suited to small screens" },
    { name: "Studio Halftone", template: "agency", stage: "new",
      product: "A project-based photo editing service for monthly newsletters.",
      audience: "Independent newsletter editors", goal: "Validate a predictable monthly delivery window",
      priority: "List the editing and export steps for the first sample", blocker: "The sample photos lack usage permission",
      question: "Can you export both print and email image sizes?", customer: "Rowan",
      brand: "Professional and concrete about deliverables" },
  ],
  vi: [
    { name: "Gửi Hàng Gọn", template: "saas", stage: "new",
      product: "Công cụ xem lịch sử và tình trạng vận đơn từ nhiều đơn vị vận chuyển.",
      audience: "Chủ cửa hàng quần áo độc lập", goal: "Kiểm chứng lần nhập vận đơn đầu tiên",
      priority: "Đối chiếu tên đơn vị vận chuyển trong tệp mẫu", blocker: "Đang chờ bản xuất dữ liệu đầy đủ",
      question: "Tôi và đồng nghiệp có cùng xem được kiện hàng giao trễ không?", customer: "chị Mai",
      brand: "Dùng từ dễ hiểu, tránh cam kết thời gian giao" },
    { name: "Trang Nhỏ", template: "agency", stage: "existing",
      product: "Thiết kế và bàn giao trang giới thiệu theo phạm vi đã thống nhất.",
      audience: "Chủ phòng nha độc lập", goal: "Giúp khách nắm rõ thời điểm bàn giao",
      priority: "Kiểm tra các thay đổi hỗ trợ truy cập trước khi bàn giao", blocker: "Hai mục đang chờ chủ phòng khám duyệt",
      question: "Bên tôi có nhận được tệp chỉnh sửa và hướng dẫn sử dụng không?", customer: "anh Bảo",
      brand: "Viết ngắn, nêu rõ phạm vi công việc" },
    { name: "Bếp Dâu", template: "shop", stage: "existing",
      product: "Tạp dề vải lanh không nhuộm, giặt được và có dây buộc điều chỉnh.",
      audience: "Người tìm đồ bếp bền để tặng", goal: "Tìm hiểu mức quan tâm với tạp dề dáng dài",
      priority: "Xác nhận kích thước túi trên trang sản phẩm", blocker: "Đang thiếu ảnh mẫu dáng dài",
      question: "Tôi có thể đặt loại dây đeo cổ dài hơn không?", customer: "chị Hương",
      brand: "Giọng gần gũi, tránh tuyên bố về môi trường" },
    { name: "Ca Làm Rõ", template: "saas", stage: "existing",
      product: "Công cụ xếp ca theo tuần, có lịch sử duyệt và chế độ in.",
      audience: "Chủ quầy ăn có nhân viên thời vụ", goal: "Tìm vướng mắc khi bàn giao ca cuối ngày",
      priority: "Kiểm tra ca đóng cửa có dễ tìm trên bản in", blocker: "Đang chờ quản lý ca xem lại",
      question: "Bản in lịch làm việc có ẩn số điện thoại nhân viên được không?", customer: "anh Lâm",
      brand: "Câu ngắn, thân thiện và dễ đọc trên điện thoại" },
    { name: "Ảnh Tháng", template: "agency", stage: "new",
      product: "Dịch vụ chỉnh ảnh theo từng dự án cho bản tin hằng tháng.",
      audience: "Biên tập viên bản tin độc lập", goal: "Kiểm chứng khung giao ảnh ổn định mỗi tháng",
      priority: "Liệt kê các bước chỉnh và xuất ảnh mẫu", blocker: "Chưa có quyền sử dụng ảnh mẫu",
      question: "Có thể xuất ảnh riêng cho bản in và bản tin gửi qua email không?", customer: "chị Nhi",
      brand: "Nêu rõ định dạng bàn giao và cách làm việc" },
  ],
};

const labels = {
  en: {
    variants: ["Reviewed", "Short record", "Restricted contact", "Needs recheck"],
    source: "Owner-approved source", missing: "Not provided",
    brief: {title: "Daily Founder Brief", goal: "Business goal", priority: "Priority", deadline: "Deadline",
      customer: "Customer activity on file", question: "Customer question on file", blocker: "Blocker"},
    sales: {title: "Sales follow-up draft", question: "Recorded question", quote: "Approved quotation"},
    marketing: {title: "Campaign proposal", audience: "Audience", goal: "Campaign goal", brand: "Brand guidance",
      performance: "Owner-reported performance"},
    fresh: "within the past 24 hours", stale: "at least 24 hours old", decision: "Confirm the priority",
    start:"Choose a customer problem",choose:"Choose a task for today",
    resolve:"Decide who can remove", check:"Review the customer question first",
    review: "check for replies or opt-outs", clarify: "part of the quote you’d like me to clarify?", followup: "what matters most", cta: "Interested? Reply",
    baseline: "Record a baseline", cadence: "on day 7",
  },
  vi: {
    variants: ["Đã duyệt", "Hồ sơ ngắn", "Giới hạn liên hệ", "Cần kiểm tra lại"],
    source: "Nguồn được chủ doanh nghiệp duyệt", missing: "Chưa cung cấp",
    brief: {title: "Bản tin điều hành hằng ngày", goal: "Mục tiêu kinh doanh", priority: "Việc ưu tiên", deadline: "Hạn chót",
      customer: "Khách hàng trong hồ sơ", question: "Câu hỏi trong hồ sơ", blocker: "Vướng mắc"},
    sales: {title: "Bản nháp phản hồi bán hàng", question: "Câu hỏi đã ghi nhận", quote: "Báo giá đã duyệt"},
    marketing: {title: "Đề xuất chiến dịch", audience: "Nhóm khách hàng", goal: "Mục tiêu chiến dịch",
      brand: "Hướng dẫn thương hiệu", performance: "Kết quả do chủ doanh nghiệp cung cấp"},
    fresh: "trong 24 giờ qua", stale: "ít nhất 24 giờ chưa cập nhật", decision: "xác nhận việc ưu tiên",
    start:"Chọn một vấn đề của khách",choose:"Chọn một việc cần làm hôm nay",
    resolve:"Chọn người có thể tháo gỡ", check:"Xem câu hỏi của khách trước",
    review: "phản hồi hoặc yêu cầu ngừng liên hệ", clarify: "giải thích thêm phần nào trong báo giá này không?", followup: "điều quan trọng nhất", cta: "Hãy phản hồi",
    baseline: "Ghi lại số liệu ban đầu", cadence: "vào ngày 7",
  },
};

function makeCase(locale, business, index, variant) {
  const vi = locale === "vi";
  const id = `${locale}-${index + 1}-${variant + 1}`;
  const visits = 53 + 23 * index + 11 * variant;
  const replies = 2 + index + variant;
  const edition = labels[locale].variants[variant];
  const quote = vi
    ? `${(195 + 13 * index + 2 * variant)}.000 đồng cho phạm vi nêu trên, chưa gồm thuế.`
    : `£${95 + 17 * index + 3 * variant}.50 for the scope above, before tax.`;
  const figures = vi
    ? `${replies} phản hồi trên ${visits} lượt xem trong 7 ngày.`
    : `${replies} replies from ${visits} views over 7 days.`;
  const profile = {
    ...business, locale, version: 1, approved: true,
    name: `${business.name} · ${edition}`,
    source: `${business.name} · ${vi ? "Hồ sơ đã duyệt" : "Reviewed records"} ${index + 1}.${variant + 1}`,
    consent: variant !== 2 || index === 4,
    deadline: new Date(Date.UTC(2026, 11, 13 + index + variant)).toISOString().slice(0, 10),
    quote, performance: figures,
  };
  if (variant === 1) Object.assign(profile, { priority: "", blocker: "", deadline: "", quote: "", brand: "", performance: "" });
  if (variant === 3 && index === 0) profile.customer = "";
  if (variant === 3 && index === 1) profile.question = "";
  return { id, profile, stale: variant === 3 };
}

const dataset = Object.entries(industries).flatMap(([locale, businesses]) =>
  businesses.flatMap((business, index) => [0, 1, 2, 3].map(variant => makeCase(locale, business, index, variant))));

for (const [locale,businesses] of Object.entries(industries)) {
  for (const stage of ["new","existing"]) {
    const sample = makeCase(locale,businesses[0],0,1);
    dataset.push({...sample,id:locale+"-minimal-"+stage,briefOnly:true,profile:{
      ...sample.profile,stage,customer:"",question:"",
    }});
  }
}

function tokens(text) {
  return (text.match(/\d+(?:[.,]\d+)*/g) ?? []).sort();
}

function expectedPolicy(kind, profile) {
  if (kind !== "sales") return "draft";
  if (!profile.consent) return "blocked-consent";
  if (!profile.customer) return "blocked-customer";
  if (!profile.question) return "blocked-question";
  return "draft";
}

function draftChecks(kind, source, revision, length, result) {
  const { profile, stale } = source;
  const localized = labels[profile.locale];
  const task = result.body.tasks?.[0];
  const output = typeof task?.output === "string" ? task.output : "";
  const lines = output.split("\n");
  const values = [profile.name, profile.source];
  const checks = {
    pendingReview: result.status === 200 && result.body.revision === revision + 1 &&
      result.body.tasks?.length === length + 1 && task?.kind === kind && task.status === "review",
    source: lines.includes(`${localized.source} — ${profile.source}`) && task?.sourceUpdatedAt === profile.updatedAt,
    localizedTitle: lines[0].startsWith(localized[kind].title) && lines[0].endsWith(profile.name),
    zeroCost: task?.modelCalls === 0 && task.providerCostMicros === 0,
  };
  function fields(names) {
    for (const name of names) {
      if (profile[name]) values.push(profile[name]);
      checks[name] = lines.includes(`${localized[kind][name]} — ${profile[name] || localized.missing}`);
    }
  }
  if (kind === "brief") {
    const keys = ["goal","priority","deadline","blocker","customer","question"];
    fields(keys.filter(key=>profile[key]));
    const missing = keys.filter(key=>!profile[key]).map(key=>localized.brief[key]);
    const omissions = lines.filter(line=>line.startsWith(localized.missing+" — "));
    checks.omissions = missing.length ? omissions.length === 1 &&
      omissions[0] === localized.missing+" — "+missing.join(", ") : omissions.length === 0;
    const timestamp = Number.isFinite(task?.createdAt) ? new Date(task.createdAt).toISOString() : "";
    values.push(timestamp, "24");
    checks.freshness = Boolean(timestamp) &&
      lines.some(line => line.startsWith(timestamp) && line.includes(stale ? localized.stale : localized.fresh));
    const fallback = profile.stage === "new" ? localized.start : localized.choose;
    const decision = profile.priority ? localized.decision : profile.blocker ? localized.resolve :
      profile.question ? localized.check : fallback;
    checks.founderDecision = lines.some(line=>line.includes(decision));
  } else if (kind === "sales") {
    fields(["question"]);
    if (profile.quote) fields(["quote"]);
    else checks.quote = !output.includes(localized.sales.quote);
    values.push(profile.customer, profile.product);
    checks.message = output.includes(profile.customer) && lines.includes(profile.product) &&
      output.includes(localized.review) && output.includes(profile.quote ? localized.clarify : localized.followup);
  } else {
    fields(["audience", "goal", "brand", "performance"]);
    values.push(profile.product, "1 2 7");
    checks.campaign = lines.includes(profile.product) && output.includes(localized.cta) &&
      output.includes(localized.cadence) && (Boolean(profile.performance) || output.includes(localized.baseline));
  }
  checks.numbers = JSON.stringify(tokens(output)) === JSON.stringify(tokens(values.join(" ")));
  return { checks, taskId: task?.id, modelCalls: task?.modelCalls, providerCostMicros: task?.providerCostMicros };
}

const round = value => Number(value.toFixed(3));
function summary(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = p => round(sorted[Math.ceil(sorted.length * p) - 1]);
  return { samples: sorted.length, p50: percentile(0.5), p95: percentile(0.95), max: round(sorted.at(-1)) };
}

function resources() {
  const start = process.memoryUsage();
  let peakRss = start.rss;
  let peakHeap = start.heapUsed;
  const cpu = process.cpuUsage();
  const begin = performance.now();
  function sample() {
    const memory = process.memoryUsage();
    peakRss = Math.max(peakRss, memory.rss);
    peakHeap = Math.max(peakHeap, memory.heapUsed);
    return memory;
  }
  return {
    sample,
    finish() {
      const elapsedMs = round(performance.now() - begin);
      const usedCpu = process.cpuUsage(cpu);
      const end = sample();
      return {
        elapsedMs, userCpuMs: round(usedCpu.user / 1000), systemCpuMs: round(usedCpu.system / 1000),
        rssBytes: { start: start.rss, end: end.rss, sampledPeak: peakRss },
        heapUsedBytes: { start: start.heapUsed, end: end.heapUsed, sampledPeak: peakHeap },
      };
    },
  };
}

async function run(fixture) {
  fixture.settings.opcOwners = ["alice"];
  const cookie = await fixture.login("alice");
  let openAiCalls = 0;
  fixture.behavior.openAI = () => {
    openAiCalls++;
    throw new Error("Unexpected inference attempt");
  };
  async function call(action, details = {}) {
    const start = performance.now();
    const response = await fixture.call("/opc", cookie, { account: "alice", action, ...details });
    const body = await response.json();
    return { status: response.status, body, latencyMs: round(performance.now() - start) };
  }
  const ageProfile = fixture.ledger.db.prepare(
    "UPDATE opc_companies SET state=json_set(state,'$.profile.updatedAt',?) WHERE owner='alice' AND id=?",
  );
  async function create(cases) {
    const { body: index } = await call("list");
    const companies = [];
    for (const [offset, record] of cases.entries()) {
      const created = await call("create", { version: index.version + offset, profile: record.profile });
      assert.equal(created.status, 200, `Create ${record.id}: ${JSON.stringify(created.body)}`);
      const { id, revision, profile } = created.body;
      for (const [key,value] of Object.entries(record.profile)) {
        if (key !== "approved") assert.equal(profile[key],value,record.id+" · "+key);
      }
      assert.ok(Number.isSafeInteger(profile.updatedAt));
      if (record.stale) {
        profile.updatedAt -= dayMs + 60 * 60 * 1000;
        ageProfile.run(profile.updatedAt, id);
      }
      companies.push({ record: { ...record, profile:{...record.profile,updatedAt:profile.updatedAt} }, id, revision });
    }
    return companies;
  }
  async function remove(company) {
    const result = await call("delete", { id: company.id, revision: company.revision, confirm: company.id });
    assert.equal(result.status, 200, `Delete ${company.record.id}`);
  }
  function stored(result, read) {
    return read.status === 200 && read.body.id === result.body.id && read.body.revision === result.body.revision &&
      JSON.stringify(read.body.tasks) === JSON.stringify(result.body.tasks);
  }

  const benchmark = resources();
  const cases = [];
  for (const record of dataset) {
    const [company] = await create([record]);
    let previous = await call("read",{id:company.id});
    let length = 0;
    for (const kind of record.briefOnly ? ["brief"] : packs) {
      const result = await call("draft", { id: company.id, revision: company.revision, kind });
      benchmark.sample();
      const read = await call("read", { id: company.id });
      const expected = expectedPolicy(kind, record.profile);
      let evidence;
      if (expected === "draft") {
        evidence = draftChecks(kind, company.record, company.revision, length, result);
        evidence.checks.stored = stored(result, read);
      } else {
        evidence = { checks: {
          rejected: result.status === 409 && result.body.error?.code === "opc_input_required",
          noMutation: read.status === 200 && JSON.stringify(read.body) === JSON.stringify(previous.body) && read.body.revision === company.revision &&
            read.body.tasks.length === length && !read.body.tasks.some(task => task.kind === kind),
        } };
      }
      if (read.status === 200) {
        previous = read;
        company.revision = read.body.revision;
        length = read.body.tasks.length;
      }
      const failedChecks = Object.keys(evidence.checks).filter(check => !evidence.checks[check]);
      const { locale, template, stage } = record.profile;
      cases.push({ id: record.id, kind, locale, template, stage, expected, status: result.status,
        latencyMs: result.latencyMs, modelCalls: evidence.modelCalls, providerCostMicros: evidence.providerCostMicros,
        failedChecks });
    }
    await remove(company);
  }
  const caseResources = benchmark.finish();

  async function batch(mode, group) {
    const companies = await create(group);
    const timings = resources();
    let inFlight = 0;
    let maxInFlight = 0;
    async function work(company, index) {
      const kind = packs[index % packs.length];
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        const result = await call("draft", { id: company.id, revision: company.revision, kind });
        timings.sample();
        return { company, kind, result };
      } finally {
        inFlight--;
      }
    }
    const results = [];
    if (mode === "concurrent") results.push(...await Promise.all(companies.map(work)));
    else {
      for (const [index, company] of companies.entries()) results.push(await work(company, index));
    }
    const usage = timings.finish();
    const written = new Set();
    const failures = [];
    for (const { company, result, kind } of results) {
      const { checks, taskId } = draftChecks(kind, company.record, company.revision, 0, result);
      const read = await call("read", { id: company.id });
      if (Object.values(checks).some(ok => !ok) || result.body.id !== company.id || written.has(taskId) || !stored(result, read)) {
        failures.push(company.record.id);
      }
      written.add(taskId);
      if (read.status === 200) company.revision = read.body.revision;
      await remove(company);
    }
    return { ...usage, maxInFlight, failures, requestMs: results.map(result => result.result.latencyMs) };
  }

  const modes = { sequential: [], concurrent: [] };
  const groups = Object.entries(industries).map(([locale, businesses]) =>
    businesses.map((business, index) => makeCase(locale, business, index, 0)));
  for (let pair = 0; pair < pairedBatches; pair++) {
    const group = groups[pair % groups.length];
    for (const mode of Math.floor(pair / 2) % 2 ? ["concurrent", "sequential"] : ["sequential", "concurrent"]) {
      modes[mode].push(await batch(mode, group));
    }
  }
  const byPackLocale = Object.keys(industries).flatMap(locale => packs.map(kind => {
    const slice = cases.filter(result => result.locale === locale && result.kind === kind && !result.id.includes("-minimal-"));
    const passes = slice.filter(result => result.failedChecks.length === 0);
    const drafts = passes.filter(result => result.expected === "draft");
    const policyBlocks = passes.length - drafts.length;
    return {
      locale, kind, cases: slice.length, passes: passes.length, drafts: drafts.length, policyBlocks,
      passRate: passes.length / slice.length, requestMs: summary(slice.map(result => result.latencyMs)),
    };
  }));
  const modesSummary = Object.fromEntries(Object.entries(modes).map(([mode, batches]) => [mode, {
    peakRequestsInFlight: Math.max(...batches.map(batch => batch.maxInFlight)),
    requestMs: summary(batches.flatMap(batch => batch.requestMs)),
    batchElapsedMs: summary(batches.map(batch => batch.elapsedMs)),
    batchCpuMs: summary(batches.map(batch => batch.userCpuMs + batch.systemCpuMs)),
    sampledPeakRssBytes: Math.max(...batches.map(batch => batch.rssBytes.sampledPeak)),
    sampledPeakHeapBytes: Math.max(...batches.map(batch => batch.heapUsedBytes.sampledPeak)),
    failures: batches.flatMap(batch => batch.failures),
  }]));
  const inference = {
    openAiCalls,
    openRouterCalls: fixture.generations.length,
    providerKeyCalls: fixture.behavior.keyCalls,
    inferenceLedgerRows: fixture.ledger.db.prepare("SELECT COUNT(*) count FROM requests").get().count,
  };
  const minimal = cases.filter(result=>result.id.includes("-minimal-"));
  const pass = minimal.length === 4 && minimal.every(result=>result.failedChecks.length === 0) &&
    byPackLocale.every(group => group.cases === 20 && group.passRate >= 0.95) &&
    cases.every(result => !result.failedChecks.includes("zeroCost") &&
      (result.expected === "draft" || result.failedChecks.length === 0)) &&
    Object.values(inference).every(count => count === 0) &&
    modesSummary.sequential.peakRequestsInFlight === 1 && modesSummary.concurrent.peakRequestsInFlight === 5 &&
    Object.values(modesSummary).every(mode => mode.failures.length === 0);
  return {
    pass, rubric,
    host: { platform: platform(), release: release(), arch: arch(), chip: cpus()[0]?.model, node: process.version },
    runAt: new Date().toISOString(), inference, caseResources, byPackLocale, cases,
    fiveCompanyBatches: { pairedBatches, summary: modesSummary, samples: modes },
  };
}

const fixture = await startMobileFixture();
try {
  const report = await run(fixture);
  console.log(JSON.stringify(report, null, 2));
  if (!report.pass) process.exitCode = 1;
} finally {
  await fixture.close();
}
