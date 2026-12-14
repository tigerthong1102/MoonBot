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
  return { committed, percent: Math.min(100, Math.floor((100 * committed) / allowance)) };
}

export function renderAllowanceNotice(root, percent, node) {
  if (percent < 50) return;
  node(
    root,
    "strong",
    percent >= 100
      ? "Đã hết hạn mức Managed, tính cả khoản đang giữ"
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
      ? "Đã chạm trần Managed. Lượt Managed mới có thể bị từ chối. Có thể dùng BYOK hoặc mô hình cục bộ, hoặc chờ kỳ tiếp theo."
      : "Kiểm tra các lượt bên dưới. Với việc chưa cần chạy bằng Managed, có thể chuyển sang BYOK hoặc mô hình cục bộ để giữ hạn mức.",
  );
  const historyLink = node(root, "a", "Xem lịch sử theo tác vụ");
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
