import { t } from "./billing-language.js";

const kindLabels = {
  memory: t("Ghi chú cá nhân", "Personal notes"),
  workbook: t("Phân tích hai cột Excel", "Two-column Excel analysis"),
  chat: t("Trò chuyện", "Chat"),
  team: t("Nhóm AI", "AI team"),
  sheet: t("Bảng tính", "Spreadsheet"),
  routine: t("Lịch định kỳ", "Routine"),
  other: t("Tác vụ khác", "Other task"),
};

const roleLabels = {
  memory: t("Rút ý chính", "Summarize notes"),
  chief: t("Điều hành", "Team lead"),
  salesDesk: t("Bán hàng", "Sales"),
  finance: t("Tài chính", "Finance"),
  growth: t("Tiếp thị", "Marketing"),
  operations: t("Vận hành", "Operations"),
  coordinator: t("Tổng hợp", "Summary"),
  analyst: t("Phân tích bảng", "Spreadsheet analysis"),
  report: t("Báo cáo", "Report"),
  scheduler: t("Tác vụ định kỳ", "Scheduled task"),
};

export function allowanceProgress(used, pending, allowance) {
  const committed = used + pending;
  const percent = committed >= allowance ? 100 : Number((BigInt(committed) * 100n) / BigInt(allowance));
  return { committed, percent };
}

export function noticeSettings(root, policy, { node, action, control }) {
  const section = node(root, "details", "");
  section.id = "usage-notices";
  node(section, "summary", "Cảnh báo hạn mức · phiên bản " + policy.version);
  node(section, "p", "Áp dụng cho mọi gói sau khi tải lại số dư. Tính cả phần đang giữ. Không đổi giá hoặc hạn mức. Mốc 100% luôn bật.");
  const inputs = policy.thresholds.map((value, i) => {
    const input = node(node(section, "label", "Mốc " + (i + 1) + " (%)"), "input", "");
    input.type = "number";
    input.min = "1";
    input.max = "99";
    input.step = "1";
    input.value = value;
    return input;
  });
  const preview = node(section, "p", "");
  preview.setAttribute("role", "status");
  const read = () => inputs.map((input) => input.valueAsNumber);
  const update = () => {
    const values = read();
    const valid = values.every((n, i) => Number.isInteger(n) && n > (i ? values[i - 1] : 0) && n < 100);
    preview.textContent = valid
      ? "Sẽ cảnh báo tại " + [...values, 100].join("% · ") + "%"
      : "Nhập ba số nguyên tăng dần từ 1 đến 99.";
    return valid;
  };
  section.addEventListener("input", update);
  action(section, "Điền mức mặc định", () => {
    inputs.forEach((input, i) => { input.value = [50, 80, 95][i]; });
    update();
  });
  action(section, "Lưu mốc cảnh báo", () => {
    if (update()) return control("notices", policy.version, { thresholds: read() });
  });
  update();
}

export function renderAllowanceNotice(root, percent, node, noticeAt) {
  if (percent < 100 && (noticeAt == null ? percent < 50 : noticeAt === 0)) return;
  node(
    root,
    "strong",
    percent >= 100
      ? t("Đã hết hạn mức Managed, tính cả khoản đang giữ", "No allowance left when holds are included")
      : noticeAt != null
        ? t("Đã dùng hoặc đang giữ ít nhất " + noticeAt + "% hạn mức", "At least " + noticeAt + "% of your allowance is used or on hold")
        : percent >= 95
          ? t("Sắp hết hạn mức, tính cả khoản đang giữ", "Almost out of allowance, including holds")
          : percent >= 80
            ? t("Đã dùng hoặc đang giữ ít nhất 80% hạn mức", "At least 80% of your allowance is used or on hold")
            : t("Đã dùng hoặc đang giữ ít nhất một nửa hạn mức", "At least half your allowance is used or on hold"),
  );
  node(
    root,
    "p",
    percent >= 100
      ? t("Đã chạm trần Managed. Lượt Managed mới có thể bị từ chối. Bạn có thể chờ kỳ tiếp theo hoặc tự chọn tài khoản AI cá nhân hay mô hình trên máy.", "New requests may be declined. Wait for the next period or select your own provider or a local model in the app.")
      : t("Để tiết kiệm hạn mức gói, bạn có thể tự chọn tài khoản AI cá nhân hoặc mô hình trên máy.", "To save your allowance, you can choose your own provider or a local model in the app."),
  );
  const historyLink = node(node(root, "p", ""), "a", t("Xem lịch sử theo tác vụ", "View usage by task"));
  historyLink.href = "#history";
}

export function renderUsage(root, usage, { node, usd, date }) {
  root.replaceChildren();
  node(root, "h3", t("Chi tiết sử dụng Managed", "AI usage by task"));
  node(
    root,
    "p",
    t("Tối đa 100 lượt gần nhất của tài khoản, gồm ngày, tác vụ, bước, vai trò, mô hình và chi phí. Không lưu nội dung hội thoại ở đây. BYOK và mô hình cục bộ không trừ hạn mức Managed này.", "See the task, model and cost for up to 100 recent requests. This list excludes conversation text. Local models and your own provider do not use your plan allowance."),
  );
  if (!usage.length) {
    node(root, "p", t("Chưa có lượt Managed.", "No usage on this account yet."));
    return;
  }
  for (const row of usage) {
    const entry = node(root, "section", "");
    node(
      entry,
      "h4",
      (kindLabels[row.kind] ?? t("Tác vụ Managed", "AI task")) +
        (row.step == null ? "" : t(" · Bước ", " · Step ") + (row.step + 1)) +
        (row.role ? " · " + (roleLabels[row.role] ?? row.role) : ""),
    );
    node(entry, "p", date(row.created) + " · Managed · " + row.model);
    node(entry, "p", t("Mã tác vụ · ", "Task ID · ") + row.taskId);
    if (row.state === "held") {
      node(entry, "strong", t("Đang giữ tối đa ", "On hold up to ") + usd(row.held));
      if (row.cost != null) node(entry, "p", t("Đã chốt đến nay · ", "Confirmed so far · ") + usd(row.cost));
    } else if (row.cost != null) {
      node(entry, "p", t("Đã chốt · ", "Final cost · ") + usd(row.cost) + t(" · Dự phòng ban đầu ", " · Initially reserved ") + usd(row.held));
    } else node(entry, "p", t("Chi phí chưa được xác nhận.", "Cost not confirmed yet."));
  }
}

export function renderSandboxExposure(root, exposure, { node, usd }) {
  const data = exposure?.sandbox;
  if (!data) return;
  const section = node(root, "details", "");
  node(section, "summary", "Ngân sách môi trường thử");
  node(
    section,
    "p",
    {
      funded: "Đã xác minh đủ để trang trải các cam kết hiện tại",
      low: "Ngân sách đã kiểm tra thấp hơn tổng cam kết hiện tại",
      unknown: "Chưa xác minh được ngân sách hiện có",
    }[data.status] ?? "Trạng thái ngân sách chưa xác định",
  );
  node(
    section,
    "p",
    {
      provider: "Nguồn: số liệu hạn mức và credits của OpenRouter",
      declared: "Nguồn: khai báo ngân sách có thời hạn",
      unknown: "Nguồn: chưa xác minh",
    }[data.source] ?? "Nguồn: chưa khai báo",
  );
  node(
    section,
    "p",
    "Đã cam kết " +
      usd(data.committed) +
      " · Đang giữ " +
      usd(data.held) +
      " · " +
      data.pending +
      " đơn đang chờ.",
  );
  if (
    data.status === "unknown" ||
    data.capacity == null ||
    data.workspaceRemaining == null ||
    data.headroom == null
  ) {
    node(section, "p", "Chưa đủ dữ liệu để tính ngân sách còn lại. Tạm dừng cấp phát mới.");
    return;
  }
  node(
    section,
    "p",
    "Hạn mức workspace còn " +
      usd(data.workspaceRemaining) +
      " · Sức chứa " +
      usd(data.capacity) +
      " · Dư địa " +
      usd(data.headroom) +
      ". Đây không phải số dư tổng của tài khoản OpenRouter.",
  );
  node(
    section,
    "p",
    data.newOrders > 0 ? "Còn " + data.newOrders + " suất cấp phát mới." : "Hiện không còn suất cấp phát mới.",
  );
  const checkedAt = data.at ? new Date(data.at).toLocaleString("vi-VN") : "chưa có dữ liệu";
  node(section, "p", "Kiểm tra lúc " + checkedAt + ". Số tiền tính bằng USD.");
}
