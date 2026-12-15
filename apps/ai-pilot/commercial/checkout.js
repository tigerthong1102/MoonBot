const token = "PADDLE_CLIENT_TOKEN";
if (token.startsWith("test_")) window.Paddle.Environment.set("sandbox");
else if (!token.startsWith("live_")) throw new Error("client_token");
window.Paddle.Initialize({
  token,
  eventCallback(event) {
    if (event.name === "checkout.completed") location.replace("/?checkout=returned");
  },
});
