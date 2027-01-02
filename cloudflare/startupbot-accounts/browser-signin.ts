// The browser starts a fresh request in its own HttpOnly vault. No link, storage
// entry or third-party window can supply the grant to this confirmation screen.
export const browserSignIn = String.raw`
let webLogin;
async function beginWebLogin() {
  if (location.hash !== "#web" || !window.opener) return;
  status.textContent = lang === "vi" ? "Đang kết nối với StartupBot…" : "Connecting to StartupBot…";
  const {port1, port2} = new MessageChannel();
  const opener = window.opener;
  window.opener = null;
  return new Promise(resolve => {
    const end = () => {
      status.textContent = lang === "vi" ? "Hãy thử lại từ app.startupbot.ai." : "Try again from app.startupbot.ai.";
      port1.close();
      resolve();
    };
    const timer = setTimeout(end, 30000);
    port1.onmessage = event => {
      clearTimeout(timer);
      port1.onmessage = null;
      const {code, email:address} = event.data || {};
      if (typeof code === "string" && /^[0-9A-F]{10}$/.test(code) &&
          typeof address === "string" && address.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) {
        status.textContent = "";
        email = address;
        webLogin = {code, email, port:port1};
      } else return end();
      resolve();
    };
    opener.postMessage("startupbot.web.ready", "https://app.startupbot.ai", [port2]);
  });
}
function cancelWebLogin() {
  if (!webLogin) return;
  webLogin.port.postMessage("cancel");
  webLogin.port.close();
  webLogin = null;
}
function confirmWebLogin(p) {
  const request = webLogin;
  p.append(el("h2", t("Sign in to StartupBot", "Đăng nhập StartupBot")), el("p",user.email,"muted"));
  if (request.email !== user.email.trim().toLowerCase()) {
    note(p,t("The email addresses don't match. Start again in the app with this email.",
      "Địa chỉ email không khớp. Hãy quay lại ứng dụng và đăng nhập bằng email này."));
  } else {
    const confirm = actionButton(t("Continue to app.startupbot.ai","Tiếp tục trên app.startupbot.ai"),async () => {
      if (webLogin !== request) return;
      await api("/v1/device/approve", {code:request.code});
      request.port.onmessage = event => {
        if (event.data !== "done") return;
        request.port.close();
        window.close();
      };
      request.port.postMessage("approved");
      webLogin = null;
      go("account");
      status.textContent = t("Return to app.startupbot.ai.", "Quay lại app.startupbot.ai.");
    }, "primary");
    p.append(confirm);
  }
  links(p,[[t("Cancel","Hủy"), () => { cancelWebLogin(); go("account"); }]]);
}
`;
