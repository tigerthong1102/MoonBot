// Modified distributions must carry the applicable upstream notices (Apache-2.0 §4).
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const common = [
  "THIRD_PARTY_NOTICES", "NOTICE", "LICENSE",
  "packages/phone-protocol/src/open-bot-avatar/LICENSE",
  ...["agenticos-memory-evals/NOTICE", "cache-tax/LICENSE", "hermes-agent/LICENSE",
    "hpke-js/common-LICENSE.txt", "hpke-js/core-LICENSE.txt", "minimock/LICENSE", "models-dev/LICENSE",
    "onepassword-sdk/LICENSE", "opencode/LICENSE", "orca/LICENSE", "provider-icons/LICENSE-Lobe-Icons.txt",
    "psychoscript/acorn-LICENSE.txt", "psychoscript/psychoscript-LICENSE.txt", "t3-code/LICENSE",
    "native-runtime/README.md"].map(name => "third_party/" + name),
  ...readdirSync(join(root, "public/licenses")).sort().map(name => "public/licenses/" + name),
];

export function distributionNotices() {
  return common.map(file => "===== " + file + " =====\n\n" + readFileSync(join(root, file), "utf8")).join("\n\n");
}

export function shipServerNotices(directory) {
  mkdirSync(join(directory, "licenses"), { recursive: true });
  writeFileSync(join(directory, "licenses", "THIRD_PARTY_NOTICES.txt"), distributionNotices());
}
