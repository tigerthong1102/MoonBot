export const vnd = (amount) => new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 }).format(amount) + " ₫";
export async function payos(plan, price, revision, version, api, refresh) {
  if (
    !window.confirm(
      "Thanh toán một lần " + vnd(price) + " cho gói " + plan.name + " trong một tháng. Gói không tự gia hạn.",
    )
  )
    return;
  const result = await api("payos", { plan: plan.id, revision, version, amount: price });
  if (result.url) location.assign(result.url);
  else if (result.paid) await refresh();
  else throw new Error("Chưa xác nhận được đơn payOS. Cập nhật trạng thái trước khi thử lại.");
}

export function payosRateSettings(root, rates, revision, control, node, action) {
  const section = node(root, "details", "");
  node(section, "summary", "Giá payOS bằng đồng Việt Nam · phiên bản " + rates.version);
  node(
    section,
    "p",
    "Đặt giá riêng cho từng gói. Nhập 0 để tắt hoặc từ 2.000 đến 999.999.999 VND. Giá áp dụng cho kỳ mua mới một tháng, không tự gia hạn. Danh mục hiện tại là " +
      revision +
      ".",
  );
  if (rates.version && rates.catalogRevision !== revision)
    node(section, "p", "Danh mục đã thay đổi. Hãy kiểm tra hạn mức AI và lưu lại giá VND để áp dụng cho đơn mới.");
  const prices = {};
  for (const [id, title] of [
    ["plus", "Plus · VND"],
    ["super", "Super · VND"],
    ["ultra", "Ultra · VND"],
  ]) {
    const input = node(node(section, "label", title), "input", "");
    input.type = "number";
    input.min = "0";
    input.step = "1";
    input.value = String(rates.prices[id] ?? 0);
    prices[id] = input;
  }
  action(section, "Lưu giá payOS mới", async () => {
    const next = Object.fromEntries(
      Object.entries(prices).map(([id, input]) => {
        const amount = input.valueAsNumber;
        if (!Number.isSafeInteger(amount) || (amount !== 0 && (amount < 2000 || amount > 999999999)))
          throw Error("Mỗi giá payOS phải là 0 để tắt hoặc số nguyên từ 2.000 đến 999.999.999 VND.");
        return [id, amount];
      }),
    );
    const description = Object.entries(next)
      .map(([id, amount]) => id + ": " + (amount ? amount.toLocaleString("vi-VN") + " ₫" : "tắt"))
      .join(" · ");
    if (
      !window.confirm(
        "Xác nhận bảng giá payOS phiên bản mới · " +
          description +
          " · Danh mục " +
          revision +
          ". Giá thanh toán một tháng, không tự gia hạn.",
      )
    )
      return;
    await control("payosRates", rates.version, { prices: next, revision });
  });
}
