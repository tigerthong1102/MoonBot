const DODO_CHECKOUT_ORIGINS = Object.freeze({
  live: "https://checkout.dodopayments.com",
  sandbox: "https://test.checkout.dodopayments.com",
});

export function checkoutDestination(
  url,
  billingProvider,
  environment,
  invalidMessage = "Checkout could not open. Check your order before continuing.",
) {
  if (billingProvider !== "dodo") return url;
  let destination;
  try {
    destination = new URL(url);
  } catch {
    throw new Error(invalidMessage);
  }
  const origin = DODO_CHECKOUT_ORIGINS[environment];
  if (
    !origin ||
    destination.protocol !== "https:" ||
    destination.origin !== origin ||
    !/^\/session\/cks_[A-Za-z0-9_-]+$/.test(destination.pathname) ||
    destination.search ||
    destination.hash ||
    destination.username ||
    destination.password
  ) {
    throw new Error(invalidMessage);
  }
  return destination.href;
}

export function checkoutProviderName(billingProvider, environment) {
  if (billingProvider === "dodo") return environment === "live" ? "Dodo" : "Dodo Test";
  return "Paddle";
}

export function checkoutActionLabel({ billingProvider, environment, restart, t }) {
  if (billingProvider === "dodo") {
    if (environment !== "live" && environment !== "sandbox") throw new Error("Unsupported Dodo environment");
    const name = checkoutProviderName(billingProvider, environment);
    return restart
      ? t("Đăng ký lại qua " + name, "Resubscribe with " + name)
      : t("Chọn gói qua " + name, "Choose plan with " + name);
  }
  return restart ? t("Đăng ký lại qua Paddle", "Resubscribe via Paddle") : t("Chọn gói qua Paddle", "Choose plan via Paddle");
}

export function checkoutPendingCopy({ billingProvider, environment, plan, t }) {
  const provider = checkoutProviderName(billingProvider, environment);
  const title = plan + " · " + provider + ". ";
  if (billingProvider === "dodo") {
    return {
      title,
      waiting: t(
        "Đang chờ xác nhận thanh toán. Trang sẽ tự cập nhật. Không thanh toán lại.",
        "Waiting for payment confirmation. This page will refresh automatically. Do not pay again.",
      ),
      advice: t(
        "Nếu đã thanh toán qua " + provider + ", đừng thanh toán lần nữa. Chọn Cập nhật để kiểm tra trạng thái.",
        "If you already paid through " + provider + ", do not pay again. Select Refresh to check its status.",
      ),
    };
  }
  return {
    title,
    waiting: t(
      "Đang chờ máy chủ xác nhận thanh toán. Trang sẽ tự cập nhật. Không thanh toán lại.",
      "Waiting for payment confirmation. This page updates automatically. Do not pay again.",
    ),
    advice: t(
      "Nếu đã trả tiền, đừng thanh toán lần nữa. Chọn Cập nhật để kiểm tra hoặc liên hệ hỗ trợ kèm mã giao dịch.",
      "If you have paid, do not pay again. Select Refresh or contact support with your transaction ID.",
    ),
  };
}

export function checkoutResumeLabel({ billingProvider, environment, t }) {
  if (billingProvider === "dodo") {
    const provider = checkoutProviderName(billingProvider, environment);
    return t("Tiếp tục qua " + provider + " nếu chưa thanh toán", "Continue with " + provider + " only if unpaid");
  }
  return t("Tiếp tục đơn Paddle nếu chưa trả tiền", "Resume Paddle checkout only if unpaid");
}
