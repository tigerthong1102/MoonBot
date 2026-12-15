const token = "PADDLE_CLIENT_TOKEN";
function initialize() {
  window.Paddle.Initialize({
    token,
    eventCallback(event) {
      if (event.name === "checkout.completed") location.replace("/?checkout=returned");
    },
  });
}

async function liveCheckout() {
  const view = document.documentElement.dataset.checkoutView;
  let invalid = false;
  function leave() {
    if (invalid) return;
    invalid = true;
    document.documentElement.hidden = true;
    try {
      window.Paddle?.Checkout?.close();
    } finally {
      location.replace("/");
    }
  }
  async function verify() {
    try {
      const result = await fetch("/checkout" + location.search, {
        method: "HEAD", headers: { "X-Checkout-View": view }, mode: "same-origin", cache: "no-store", redirect: "error",
      });
      if (result.status !== 204) leave();
    } catch {
      leave();
    }
    return !invalid;
  }
  if (!view) return leave();
  if (typeof BroadcastChannel === "function") {
    const channel = new BroadcastChannel("startupbot-commercial");
    channel.addEventListener("message", leave);
  }
  window.addEventListener("focus", verify);
  window.addEventListener("pagehide", () => { document.documentElement.hidden = true; });
  window.addEventListener("pageshow", (event) => { if (event.persisted) leave(); });
  if (await verify()) initialize();
}

if (token.startsWith("test_")) {
  window.Paddle.Environment.set("sandbox");
  initialize();
} else if (token.startsWith("live_")) {
  liveCheckout();
} else throw new Error("client_token");
