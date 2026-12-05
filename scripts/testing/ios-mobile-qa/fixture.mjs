import { once } from "node:events";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { createServer } from "node:tls";
import { startMobileFixture } from "../mobile-chat-fixture.mjs";

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Invalid fixture port");
const origin = "https://127.0.0.1:" + port;
const sockets = new Set();
const fixture = await startMobileFixture({ mobileOrigin: origin });
try {
  fixture.grant("iosqa");
  const tls = createServer({ cert: readFileSync("leaf.pem"), key: readFileSync("leaf.key"), minVersion: "TLSv1.2" }, client => {
    const upstream = connect(Number(new URL(fixture.url).port), "127.0.0.1");
    for (const [current, peer] of [[upstream, client], [client, upstream]]) {
      current.on("error", () => peer.destroy());
      current.on("close", () => peer.destroy());
    }
    client.pipe(upstream).pipe(client);
  });
  tls.on("connection", socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  tls.listen(port, "127.0.0.1");
  await once(tls, "listening");
  console.log("Fixture ready at " + origin + " (synthetic account iosqa@example.test, OTP 12345678)");
  await new Promise(resolve => {
    process.once("SIGTERM", resolve);
    process.once("SIGINT", resolve);
  });
  tls.close();
  for (const socket of sockets) socket.destroy();
} finally {
  await fixture.close();
}
