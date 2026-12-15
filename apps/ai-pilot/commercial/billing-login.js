import { t } from "./billing-language.js";

export function billingLogin({ el, api, channel, authNotice }) {
  const sign = el("sign");
  const { email, otp } = sign.elements;
  const submit = el("submit");
  const edit = el("editEmail");
  const resend = el("resend");
  const link = el("approvalLink");
  const instructions = t(
    "Nhập mã trên trang StartupBot trong 10 phút. Sau khi duyệt, quay lại đây và chọn Đăng nhập.",
    "Enter this code on StartupBot within 10 minutes. After approving, return here and select Sign in.",
  );
  let code;
  function reset() {
    code = undefined;
    link.removeAttribute("href");
    el("approvalCode").textContent = otp.value = authNotice.textContent = "";
    el("approval").hidden = el("code").hidden = resend.hidden = edit.hidden = true;
    otp.required = email.readOnly = false;
    submit.textContent = t("Tiếp tục", "Continue");
    email.select();
  }
  async function run(repeat = false) {
    if (submit.disabled) return;
    submit.disabled = resend.disabled = edit.disabled = email.readOnly = otp.readOnly = true;
    const address = email.value;
    authNotice.textContent = t("Đang xác minh…", "Verifying…");
    try {
      if (code || (otp.required && !repeat)) {
        if (code) {
          const result = await api("device/poll", { email: address, code });
          if (result.pending) {
            authNotice.textContent = instructions;
            return;
          }
          if (!result.ok) throw Error(t("Chưa đăng nhập được.", "Sign-in incomplete."));
        } else await api("login", { email: address, otp: otp.value });
        otp.value = "";
        channel?.postMessage("changed");
        location.reload();
        return;
      }
      const grant = repeat ? { legacy: true } : await api("device/start", { email: address });
      if (grant.legacy === true) {
        await api("otp", { email: address, language: t("vi", "en") });
        el("code").hidden = resend.hidden = false;
        otp.required = true;
        otp.value = "";
        authNotice.textContent = t("Nhập mã mới nhất trong email trong 10 phút.", "Enter the latest email code within 10 minutes.");
      } else {
        const origin = new URL(grant.issuer);
        if (origin.protocol !== "https:" || origin.origin !== grant.issuer || !/^[A-F0-9]{10}$/.test(grant.code))
          throw Error(t("Không thể mở trang xác thực.", "Cannot open the sign-in page."));
        code = grant.code;
        link.href = origin.origin + "/account#code=" + code;
        el("approvalCode").textContent = code;
        el("approval").hidden = false;
        authNotice.textContent = instructions;
        link.focus();
      }
      edit.hidden = false;
      submit.textContent = t("Đăng nhập", "Sign in");
    } catch (error) {
      if (error.code === "approval_expired") {
        reset();
        authNotice.textContent = t("Mã đã hết hạn hoặc thay đổi. Chọn Tiếp tục để lấy mã mới.",
          "The code expired or changed. Select Continue to start again.");
      } else authNotice.textContent = error.message;
    } finally {
      email.readOnly = !edit.hidden;
      submit.disabled = resend.disabled = edit.disabled = otp.readOnly = false;
      if (otp.required) otp.select();
    }
  }
  sign.addEventListener("submit", (event) => {
    event.preventDefault();
    void run();
  });
  resend.addEventListener("click", () => void run(true));
  edit.addEventListener("click", reset);
}
