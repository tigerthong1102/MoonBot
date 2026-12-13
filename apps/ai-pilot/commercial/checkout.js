window.Paddle.Environment.set("sandbox");
window.Paddle.Initialize({
  token: "TEST_CLIENT_TOKEN",
  eventCallback(event) {
    if (event.name === "checkout.completed") location.replace("/?checkout=returned");
  },
});
