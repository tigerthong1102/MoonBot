import {allowedInputs} from "./opc-roles.js";
import { reconcileCash } from "./opc-cash.js";
import { Fault } from "./ledger.mjs";

const dayMs = 24 * 60 * 60 * 1000;

const copy = {
  en: {
    missing: "Not provided",
    source: "Owner-approved source",
    brief: {
      title: "Daily Founder Brief",
      goal: "Business goal",
      priority: "Priority",
      deadline: "Deadline",
      customer: "Customer activity on file",
      question: "Customer question on file",
      blocker: "Blocker",
      stale: "The company record is at least 24 hours old. Confirm updates before acting.",
      unavailable: "The company record has no verifiable update time. Confirm its freshness before acting.",
      fresh: "The company record was updated within the past 24 hours.",
      decide: "Confirm the priority and decide how to address the blocker.",
      next: "Confirm the priority and choose the next action.",
      choose: "Choose a task for today. Set its deadline on the web by editing your company profile.",
      confirm: "Confirm today's priority.",
      review: "Review the customer question first.",
      reply: "If you have permission to follow up, open Sales reply and compare the draft with the approved terms. Flag anything missing before promising a price or a deadline.",
      check: "Review the customer question first. Check the offer and permission to follow up before drafting a reply.",
      resolve: "Decide who can remove the blocker and when to check back.",
      start: "Choose a customer problem to test today. Open First week to plan the first interview.",
    },
    sales: {
      title: "Sales follow-up draft — owner review",
      lead: "Lead status — inbound inquiry",
      question: "Recorded question",
      quote: "Approved quotation",
      review: "Before using this draft, confirm the details and check for replies or opt-outs.",
      greeting: (name) => `Hi ${name},`,
      message: (product) => `Thank you for your question. Here’s the information I have about our offer.\n\n${product}`,
      quoted: "Thanks for asking. Here’s the quote for this offer.",
      clarify: "Is there a part of the quote you’d like me to clarify?",
      action: "Could you tell me what matters most for your decision? That will help me confirm the details for you.",
    },
    marketing: {
      title: "Campaign proposal — draft for owner review",
      audience: "Audience",
      goal: "Campaign goal",
      brand: "Brand guidance",
      content: "Proposed copy",
      message: (product) => `${product}\nInterested? Reply to tell us what you'd like to learn.`,
      calendar: "Review the copy on day 1 and choose one channel and a date on day 2. Review responses on day 7 if the campaign runs.",
      performance: "Owner-reported performance",
      measure: "Record replies from the campaign. Compare with the baseline only when it uses the same metric and time period.",
      baseline: "Record a baseline and measure replies if this campaign runs.",
    },
    week: {
      title: "First-week plan",
      goal: "Business goal",
      offer: "Offer to evaluate",
      audience: "Audience",
      priority: "Owner's priority",
      blocker: "Blocker to resolve",
      new: "Hypothesis to test — this audience has a problem the offer can solve.",
      existing: "Hypothesis to test — a checklist can make one recurring task faster.",
      first: "Day 1 — Choose one customer problem and write a question to test it.",
      established: "Day 1 — Pick one recurring task and record how long it takes today.",
      learn: "Day 2 — Ask three people in that audience how they handle the problem today.",
      observe: "Day 2 — Write down the steps, inputs and common errors in the current process.",
      third: {
        saas: "Day 3 — Sketch one core product flow and ask for feedback.",
        agency: "Day 3 — Draft a one-page service offer with a clear scope and next step.",
        shop: "Day 3 — Draft one product listing and check the fulfillment steps.",
      },
      checklist: {
        saas: "Day 3 — Draft a checklist for one onboarding or support task.",
        agency: "Day 3 — Draft a checklist for one recurring client handoff or deliverable.",
        shop: "Day 3 — Draft a checklist for one order or return process.",
      },
      trial: "Day 4 — Review the draft with one person in the audience and record the feedback.",
      repeat: "Day 4 — Try the checklist on one existing example and record the time and corrections.",
      decide: "Day 5 — Review the evidence and choose the next experiment or process change.",
    },
  },
  vi: {
    missing: "Chưa cung cấp",
    source: "Nguồn được chủ doanh nghiệp duyệt",
    brief: {
      title: "Bản tin điều hành hằng ngày",
      goal: "Mục tiêu kinh doanh",
      priority: "Việc ưu tiên",
      deadline: "Hạn chót",
      customer: "Khách hàng trong hồ sơ",
      question: "Câu hỏi trong hồ sơ",
      blocker: "Vướng mắc",
      stale: "Hồ sơ doanh nghiệp đã ít nhất 24 giờ chưa cập nhật. Hãy kiểm tra thông tin trước khi xử lý.",
      unavailable: "Chưa xác định được thời điểm cập nhật hồ sơ. Hãy kiểm tra thông tin trước khi xử lý.",
      fresh: "Hồ sơ doanh nghiệp được cập nhật trong 24 giờ qua.",
      decide: "Hãy xác nhận việc ưu tiên và quyết định cách tháo gỡ vướng mắc.",
      next: "Hãy xác nhận việc ưu tiên và chọn bước tiếp theo.",
      choose: "Chọn một việc cần làm hôm nay. Mở hồ sơ công ty trên web và chọn Chỉnh sửa để đặt hạn chót.",
      confirm: "Xác nhận việc ưu tiên hôm nay.",
      review: "Xem câu hỏi của khách trước.",
      reply: "Nếu khách đã đồng ý nhận phản hồi, mở Phản hồi khách hàng và đối chiếu bản nháp với các điều khoản đã duyệt. Làm rõ phần còn thiếu trước khi chốt giá hoặc hẹn ngày giao.",
      check: "Xem câu hỏi của khách trước. Kiểm tra nội dung chào bán và sự đồng ý của khách trước khi soạn phản hồi.",
      resolve: "Chọn người có thể tháo gỡ vướng mắc và hẹn thời điểm kiểm tra lại.",
      start: "Chọn một vấn đề của khách để kiểm chứng hôm nay. Mở Tuần đầu tiên để lên kế hoạch phỏng vấn.",
    },
    sales: {
      title: "Bản nháp phản hồi bán hàng — chờ chủ doanh nghiệp duyệt",
      lead: "Trạng thái — khách hàng chủ động hỏi",
      question: "Câu hỏi đã ghi nhận",
      quote: "Báo giá đã duyệt",
      review: "Trước khi dùng bản nháp, hãy xác nhận nội dung và kiểm tra phản hồi hoặc yêu cầu ngừng liên hệ.",
      greeting: (name) => `Chào ${name},`,
      message: (product) => `Cảm ơn bạn đã gửi câu hỏi. Mình gửi bạn thông tin về sản phẩm hoặc dịch vụ bên mình.\n\n${product}`,
      quoted: "Cảm ơn bạn đã hỏi. Mình gửi bạn báo giá cho hạng mục sau.",
      clarify: "Bạn muốn mình giải thích thêm phần nào trong báo giá này không?",
      action: "Bạn có thể chia sẻ điều quan trọng nhất khi cân nhắc lựa chọn không? Mình sẽ dựa vào đó để xác nhận thông tin phù hợp.",
    },
    marketing: {
      title: "Đề xuất chiến dịch — bản nháp chờ chủ doanh nghiệp duyệt",
      audience: "Nhóm khách hàng",
      goal: "Mục tiêu chiến dịch",
      brand: "Hướng dẫn thương hiệu",
      content: "Nội dung đề xuất",
      message: (product) => `${product}\nBạn quan tâm? Hãy phản hồi và cho chúng tôi biết bạn muốn tìm hiểu điều gì.`,
      calendar: "Duyệt nội dung vào ngày 1, chọn một kênh và ngày triển khai vào ngày 2. Xem phản hồi vào ngày 7 nếu chiến dịch được triển khai.",
      performance: "Kết quả do chủ doanh nghiệp cung cấp",
      measure: "Ghi lại số phản hồi từ chiến dịch. Chỉ so sánh với số liệu ban đầu khi cùng chỉ số và khoảng thời gian.",
      baseline: "Ghi lại số liệu ban đầu và đo số phản hồi nếu chiến dịch được triển khai.",
    },
    week: {
      title: "Kế hoạch tuần đầu",
      goal: "Mục tiêu kinh doanh",
      offer: "Sản phẩm hoặc dịch vụ cần đánh giá",
      audience: "Nhóm khách hàng",
      priority: "Việc chủ doanh nghiệp ưu tiên",
      blocker: "Vướng mắc cần giải quyết",
      new: "Giả thuyết cần kiểm chứng — sản phẩm hoặc dịch vụ có thể giải quyết một vấn đề của nhóm khách hàng này.",
      existing: "Giả thuyết cần kiểm chứng — một danh sách các bước có thể rút ngắn thời gian làm một việc lặp lại.",
      first: "Ngày 1 — Chọn một vấn đề của khách hàng và soạn câu hỏi để kiểm chứng.",
      established: "Ngày 1 — Chọn một việc lặp lại và ghi nhận thời gian xử lý hiện tại.",
      learn: "Ngày 2 — Hỏi ba người trong nhóm khách hàng họ đang xử lý vấn đề đó thế nào.",
      observe: "Ngày 2 — Ghi lại các bước, dữ liệu đầu vào và lỗi thường gặp.",
      third: {
        saas: "Ngày 3 — Phác thảo một luồng thao tác chính trong sản phẩm và xin góp ý.",
        agency: "Ngày 3 — Soạn đề xuất dịch vụ một trang có phạm vi và bước tiếp theo rõ ràng.",
        shop: "Ngày 3 — Soạn một trang giới thiệu sản phẩm và kiểm tra các bước xử lý đơn hàng.",
      },
      checklist: {
        saas: "Ngày 3 — Soạn danh sách các bước cho một việc hướng dẫn người mới hoặc hỗ trợ khách hàng.",
        agency: "Ngày 3 — Soạn danh sách các bước cho một việc thường xuyên làm hoặc bàn giao cho khách hàng.",
        shop: "Ngày 3 — Soạn danh sách các bước cho một quy trình xử lý đơn hàng hoặc trả hàng.",
      },
      trial: "Ngày 4 — Cho một người trong nhóm khách hàng xem bản nháp và ghi nhận góp ý.",
      repeat: "Ngày 4 — Thử danh sách các bước trên một trường hợp sẵn có và ghi lại thời gian cùng các điểm cần sửa.",
      decide: "Ngày 5 — Xem lại kết quả và chọn thử nghiệm hoặc thay đổi quy trình tiếp theo.",
    },
  },
};

export function draft(kind, record, now) {
  return render(kind,allowedInputs(kind,record),now);
}

function render(kind, company, now) {
  const text = Object.hasOwn(copy,company.locale) ? copy[company.locale] : copy.en;
  const field = (label, value) => `${label} — ${value || text.missing}`;
  const heading = (title) => `${title} · ${company.name}`;
  const source = field(text.source, company.source);

  switch (kind) {
    case "cash": {
      const report = reconcileCash(company.cash,company.locale);
      if (report.error) throw new Fault(409,report.error);
      return [heading(company.locale === "vi" ? "Đối chiếu dòng tiền" : "Cash reconciliation"),
        field(text.source,company.cashSource),new Date(company.updatedAt).toISOString(),report.text].join("\n");
    }
    case "brief": {
      const brief = text.brief;
      const age = now - company.updatedAt;
      let freshness = brief.unavailable;
      const dated = Number.isFinite(company.updatedAt) && age >= 0;
      const fresh = dated && age < dayMs;
      if (dated) freshness = fresh ? brief.fresh : brief.stale;
      const keys = ["priority","deadline","blocker","customer","question"];
      const missing = keys.filter(key=>!company[key]).map(key=>brief[key]);
      let decision = company.stage === "new" ? brief.start : brief.choose;
      if (fresh && company.customer && company.question && !company.blocker) {
        decision = [company.priority ? brief.confirm : brief.review, brief.reply].join(" ");
      } else if (company.priority) decision = company.blocker ? brief.decide : brief.next;
      else if (company.blocker) decision = brief.resolve;
      else if (company.question) decision = brief.check;
      return [
        heading(brief.title),
        field(brief.goal, company.goal),
        ...keys.filter(key=>company[key]).map(key=>field(brief[key],company[key])),
        "",
        decision,
        "",
        ...(missing.length ? [field(text.missing,missing.join(", "))] : []),
        source,
        new Date(now).toISOString() + " · " + freshness,
      ].join("\n");
    }
    case "sales": {
      if (company.consent !== true || !company.customer?.trim() || !company.question?.trim()) {
        throw new Fault(409, "opc_input_required");
      }
      const sales = text.sales;
      return [
        heading(sales.title),
        source,
        sales.lead,
        field(sales.question, company.question),
        sales.review,
        "",
        sales.greeting(company.customer),
        ...(company.quote
          ? [sales.quoted, company.product, field(sales.quote, company.quote), sales.clarify]
          : [sales.message(company.product), sales.action]),
      ].join("\n");
    }
    case "marketing": {
      const marketing = text.marketing;
      return [
        heading(marketing.title),
        source,
        field(marketing.audience, company.audience),
        field(marketing.goal, company.goal),
        field(marketing.brand, company.brand),
        "",
        marketing.content,
        marketing.message(company.product),
        "",
        marketing.calendar,
        field(marketing.performance, company.performance),
        company.performance ? marketing.measure : marketing.baseline,
      ].join("\n");
    }
    case "week": {
      const week = text.week;
      const starting = company.stage === "new";
      return [
        heading(week.title),
        source,
        field(week.goal, company.goal),
        field(week.offer, company.product),
        field(week.audience, company.audience),
        field(week.priority, company.priority),
        field(week.blocker, company.blocker),
        "",
        starting ? week.new : week.existing,
        starting ? week.first : week.established,
        starting ? week.learn : week.observe,
        (starting ? week.third : week.checklist)[company.template] ?? (company.locale === "vi"
          ? "Ngày 3 — Chọn một cách tạo giá trị cho khách hàng và cách kiểm tra kết quả trước khi chi tiền."
          : "Day 3 — Choose one way to create customer value and how to check the result before spending."),
        starting ? week.trial : week.repeat,
        week.decide,
      ].join("\n");
    }
    default:
      throw new TypeError("Unknown OPC draft kind");
  }
}
