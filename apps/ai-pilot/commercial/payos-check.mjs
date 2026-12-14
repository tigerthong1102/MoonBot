import { createHmac, randomInt, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { payosApi } from "./payos-api.mjs";

const amounts = new Map([
  ["create-test-1000", 1000],
  ["create-test-2000", 2000],
]);
const errors = new Set([
  "payos_test_command",
  "payos_test_origin",
  "payos_test_directory",
  "payos_test_state",
  "payos_test_exists",
  "payos_test_mismatch",
  "payos_config",
  "payos_unavailable",
  "payos_response",
]);
function check(ok, code = "payos_test_state") {
  if (!ok) throw new Error(code);
}

function privateFile(path) {
  check(typeof path === "string" && isAbsolute(path) && !path.endsWith("/"));
  const parent = realpathSync(dirname(path));
  const info = statSync(parent);
  check(
    info.isDirectory() && info.uid === process.getuid?.() && (info.mode & 0o077) === 0,
    "payos_test_directory",
  );
  for (let dir = parent; ; dir = dirname(dir)) {
    check(!existsSync(join(dir, ".git")), "payos_test_directory");
    if (dirname(dir) === dir) break;
  }
  check(![".", "..", ".git"].includes(basename(path)));
  return join(parent, basename(path));
}

function persist(file, data, initial) {
  const target = initial ? file : file + "." + randomUUID();
  let fd;
  try {
    fd = openSync(target, "wx", 0o600);
    writeFileSync(fd, JSON.stringify(data) + "\n");
    fsyncSync(fd);
    if (!initial) renameSync(target, file);
  } catch (error) {
    if (!initial && fd !== undefined) unlinkSync(target);
    if (initial && error.code === "EEXIST") throw new Error("payos_test_exists");
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const parent = openSync(dirname(file), "r");
  try {
    fsyncSync(parent);
  } finally {
    closeSync(parent);
  }
}

function load(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    check(
      info.isFile() &&
        info.size <= 4096 &&
        info.uid === process.getuid?.() &&
        (info.mode & 0o777) === 0o600 &&
        info.nlink === 1,
    );
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}

// The documented read API requires an existing payment request ID. Never probe another order.
// https://payos.vn/docs/api/
export async function checkPayos(args, env, http = fetch) {
  const command = args[0] ?? "check";
  check(
    args.length <= 1 && (command === "check" || command === "status" || amounts.has(command)),
    "payos_test_command",
  );
  const clientId = env.PAYOS_CLIENT_ID;
  const checksumKey = env.PAYOS_CHECKSUM_KEY;
  const api = payosApi({ clientId, apiKey: env.PAYOS_API_KEY, checksumKey }, http);
  const origin = env.PAYOS_TEST_ORIGIN;
  check(
    typeof origin === "string" &&
      origin.startsWith("https://") &&
      URL.canParse(origin) &&
      new URL(origin).origin === origin,
    "payos_test_origin",
  );
  const file = privateFile(env.PAYOS_TEST_STATE);
  if (command === "check") return { mode: "configuration_only", connected: false, stateExists: existsSync(file) };

  const seal = (data) =>
    createHmac("sha256", checksumKey)
      .update(JSON.stringify(["payos-test-v1", clientId, origin, data]))
      .digest("hex");
  const save = (data, initial) => persist(file, { ...data, seal: seal(data) }, initial);
  if (amounts.has(command)) {
    const amount = amounts.get(command);
    const orderCode = randomInt(1_000_000_000_000, 10_000_000_000_000);
    const expiredAt = Math.floor(Date.now() / 1000) + 1800;
    const order = { orderCode, amount, expiredAt };
    // The exclusive, durable intent survives an ambiguous POST. Only a signed GET may follow.
    save(order, true);
    const { paymentLinkId, checkoutUrl, status } = await api.create({
      ...order,
      description: "SBTEST",
      returnUrl: origin + "/",
      cancelUrl: origin + "/",
    });
    save({ ...order, paymentLinkId, checkoutUrl }, false);
    return { mode: "test_link_saved", connected: true, amount, status };
  }

  const { seal: stored, ...order } = load(file);
  const { amount } = order;
  check(
    stored === seal(order) &&
      (amount === 1000 || amount === 2000) &&
      Number.isSafeInteger(order.orderCode),
  );
  const result = await api.get(order.orderCode);
  check(
    result.amount === amount && (!order.paymentLinkId || order.paymentLinkId === result.id),
    "payos_test_mismatch",
  );
  return {
    mode: order.paymentLinkId ? "test_link_status" : "unbound_order_review",
    connected: true,
    amount,
    status: result.status,
    confirmed: Boolean(order.paymentLinkId) && result.status === "PAID" && result.amountPaid === amount,
  };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await checkPayos(process.argv.slice(2), process.env)));
  } catch (error) {
    console.error(errors.has(error.message) ? error.message : "payos_test_state");
    process.exitCode = 1;
  }
}
