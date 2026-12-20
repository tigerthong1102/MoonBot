// Preloaded only for isolated contract tests. Keep the real key checks and
// shared module state, supplying a test adapter only to this server's entry.
import { registerHooks } from "node:module";
import { loadEnterpriseLayer as load } from "../enterprise.ts";
export * from "../enterprise.ts";

const dir = process.env.OMB_TEST_LICENSE_FIXTURE_DIR;
const home = process.env.OMB_DATA_DIR;
if (!dir || !home || home !== process.env.HOME || process.env.OMB_TEST_SEALED_PATH !== "1") {
  throw new Error("License fixtures require an isolated verification server");
}
delete process.env.OMB_TEST_LICENSE_FIXTURE_DIR;

export function loadEnterpriseLayer(options) {
  return load({ ...options, dir });
}

const entry = new URL("../index.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === entry && specifier === "./enterprise.ts") {
      return { url: import.meta.url, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
