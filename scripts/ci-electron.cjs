const { spawnSync } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");

const probe = `require("node:fs").accessSync(require("electron"))`;
const gatewayTimeout = /^HTTPError: Response code 504 \(Gateway Timeout\) for https:\/\/github\.com\/electron\/electron\/releases\/download\/v[\w.-]+\/electron-v[\w.-]+\.zip\r?$/m;
const resolveRuntime = () => spawnSync(process.execPath, ["--input-type=commonjs", "-e", probe], {
  encoding: "utf8", timeout: 180_000,
});

async function prepareElectron(run = resolveRuntime, sleep = wait, log = console.log) {
  for (let attempt = 1; ; attempt++) {
    const { error, stdout, stderr, status, signal } = run();
    if (stdout) log(stdout);
    if (stderr) log(stderr);
    if (error) throw error;
    if (signal) throw new Error(`Electron setup interrupted by ${signal}`);
    if (status === 0) return;
    const interrupted = stdout.includes("Downloading Electron binary...") &&
      (/^TypeError: (fetch failed|terminated)\r?$/m.test(stderr) || gatewayTimeout.test(stderr)) &&
      !/checksum|integrity|certificate/i.test(stderr);
    if (!interrupted || attempt >= 3) throw new Error(`Electron setup failed (exit ${status}, attempt ${attempt})`);
    const delay = attempt * 5000;
    log(`Electron download interrupted. Retrying setup in ${delay} ms.`);
    await sleep(delay);
  }
}

exports.prepareElectron = prepareElectron;

if (require.main === module) {
  prepareElectron().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
