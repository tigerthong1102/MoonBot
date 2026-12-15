const kindLabels = {
  chat: "Trò chuyện",
  memory: "Ghi chú cá nhân",
  team: "Nhóm AI",
  sheet: "Bảng tính",
  workbook: "Phân tích hai cột Excel",
  routine: "Lịch định kỳ",
  other: "Tác vụ khác",
};

const roleLabels = {
  memory: "Rút ý chính",
  chief: "Điều hành",
  salesDesk: "Bán hàng",
  finance: "Tài chính",
  growth: "Tiếp thị",
  operations: "Vận hành",
  coordinator: "Tổng hợp",
  analyst: "Phân tích bảng",
  report: "Báo cáo",
  scheduler: "Tác vụ định kỳ",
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
      ? "Đã hết hạn mức Managed, tính cả khoản đang giữ"
      : noticeAt != null
        ? "Đã dùng hoặc đang giữ ít nhất " + noticeAt + "% hạn mức"
        : percent >= 95
          ? "Sắp hết hạn mức, tính cả khoản đang giữ"
          : percent >= 80
            ? "Đã dùng hoặc đang giữ ít nhất 80% hạn mức"
            : "Đã dùng hoặc đang giữ ít nhất một nửa hạn mức",
  );
  node(
    root,
    "p",
    percent >= 100
      ? "Đã chạm trần Managed. Lượt Managed mới có thể bị từ chối. Bạn có thể chờ kỳ tiếp theo hoặc tự chọn tài khoản AI cá nhân hay mô hình trên máy."
      : "Để tiết kiệm hạn mức gói, bạn có thể tự chọn tài khoản AI cá nhân hoặc mô hình trên máy.",
  );
  const historyLink = node(node(root, "p", ""), "a", "Xem lịch sử theo tác vụ");
  historyLink.href = "#history";
}

export function renderUsage(root, usage, { node, usd, date }) {
  root.replaceChildren();
  node(root, "h3", "Chi tiết sử dụng Managed");
  node(
    root,
    "p",
    "Tối đa 100 lượt gần nhất của tài khoản, gồm ngày, tác vụ, bước, vai trò, mô hình và chi phí. Không lưu nội dung hội thoại ở đây. BYOK và mô hình cục bộ không trừ hạn mức Managed này.",
  );
  if (!usage.length) {
    node(root, "p", "Chưa có lượt Managed.");
    return;
  }
  for (const row of usage) {
    const entry = node(root, "section", "");
    node(
      entry,
      "h4",
      (kindLabels[row.kind] ?? "Tác vụ Managed") +
        (row.step == null ? "" : " · Bước " + (row.step + 1)) +
        (row.role ? " · " + (roleLabels[row.role] ?? row.role) : ""),
    );
    node(entry, "p", date(row.created) + " · Managed · " + row.model);
    node(entry, "p", "Mã tác vụ · " + row.taskId);
    if (row.state === "held") {
      node(entry, "strong", "Đang giữ tối đa " + usd(row.held));
      if (row.cost != null) node(entry, "p", "Đã chốt đến nay · " + usd(row.cost));
    } else if (row.cost != null) {
      node(entry, "p", "Đã chốt · " + usd(row.cost) + " · Dự phòng ban đầu " + usd(row.held));
    } else node(entry, "p", "Chi phí chưa được xác nhận.");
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
