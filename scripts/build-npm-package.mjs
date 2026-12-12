// Assemble the `startupbot` npm package: the self-contained server bundle,
// the built UI, the bundled skills and the CLI, with a package.json of its
// own. `npx startupbot serve` then needs Node 24+ and nothing else.
//
//   pnpm build:server && pnpm exec vite build && node scripts/build-npm-package.mjs
//   cd release/npm && npm pack
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { verifyEnginePayload } from "./verify-engine-payload.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "release", "npm");
const app = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

for (const required of ["dist-server/index.js", "dist-server/openmausbot.js", "dist/index.html"]) {
  if (!existsSync(join(root, required))) {
    console.error(`missing ${required}: run \`pnpm build:server && pnpm exec vite build\` first`);
    process.exit(1);
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, "dist-server"), join(out, "dist-server"), { recursive: true, filter: (file) => file !== join(root, "dist-server", "enterprise") });
cpSync(join(root, "dist"), join(out, "dist"), { recursive: true });
if (existsSync(join(root, "skills"))) cpSync(join(root, "skills"), join(out, "skills"), { recursive: true });
for (const file of ["LICENSE", "NOTICE"]) copyFileSync(join(root, file), join(out, file));

// The bin lives next to the bundle so serverEntry() finds index.js by path.
writeFileSync(join(out, "cli.js"), `#!/usr/bin/env node\nimport "./dist-server/openmausbot.js";\n`);

writeFileSync(
  join(out, "package.json"),
  JSON.stringify(
    {
      name: "startupbot",
      version: app.version,
      description: "Run the StartupBot server and pair your devices",
      license: "Apache-2.0",
      type: "module",
      bin: { startupbot: "cli.js", openmausbot: "cli.js" },
      dependencies: {
        "@1password/sdk": app.dependencies["@1password/sdk"],
        "@duckdb/node-api": app.dependencies["@duckdb/node-api"],
        "@resvg/resvg-js": app.dependencies["@resvg/resvg-js"],
      },
      files: ["cli.js", "dist-server", "dist", "skills", "LICENSE", "NOTICE", "README.md"],
      engines: { node: ">=24" },
      repository: { type: "git", url: "https://github.com/tigerthong1102/MoonBot.git" },
      homepage: "https://github.com/tigerthong1102/MoonBot#readme",
      keywords: ["startupbot", "agents", "self-hosted", "server"],
    },
    null,
    2,
  ) + "\n",
);

writeFileSync(
  join(out, "README.md"),
  `# StartupBot

Your own team of AI bots, with guided terminal setup. Requires Node 24+.

\`\`\`sh
npm install -g ./startupbot-${app.version}.tgz
startupbot
\`\`\`

Run \`startupbot\` again for the same installation. \`startupbot start\` is an alias for the bare command.

For an existing global fork installation named \`openmausbot\`, follow the
[global upgrade instructions](https://github.com/tigerthong1102/MoonBot/blob/main/docs/cli-onboarding.md#upgrade-a-global-fork-installation-named-openmausbot)
to update the existing package directory and keep the service command available.

Guided setup configures Codex or an API service. Claude uses the operator's separately
installed unmodified Claude CLI, the official Agent SDK, and an explicit Anthropic API key
or authorized cloud provider. Owners using the local desktop can install the verified SDK
from Settings → AI. For a self-hosted or operator-managed installation, set \`STARTUPBOT_CLAUDE_AGENT_SDK_DIR\` to the absolute
directory of your authorized \`@anthropic-ai/claude-agent-sdk@0.3.321\` installation.
Grok Build uses an authorized \`@cursor/sdk@1.5.4\` installation selected through
\`STARTUPBOT_GROK_BUILD_SDK_DIR\`. Restart StartupBot after configuring an SDK.

One optional step connects your phone, defaulting to Skip for now. Choose
an explicitly approved managed public HTTPS endpoint protected by pairing,
existing Tailscale, or an HTTPS reverse proxy you already configured.
Managed access uses a separate account with the hosted access service and asks permission for
the public endpoint and possible connector download. The pairing page and
basic server identity are public; chat and settings require pairing.
Tailscale must already be installed and signed in on both devices.

After the HTTPS connection is checked, scan the QR with your phone. When
you pair an Android phone the QR is an app link, so scan it inside the
StartupBot app; the web address is printed beside it if you would rather
use a browser. On iPhone or iPad, scan with Camera for Safari, or use the
app's own scanner. Choose Connect on the phone; scanning alone is not a
completed pairing. Codes
are private, single-use, and expire after five minutes. Guided phone
access permits chat and approvals, not settings or pairing administration.
Localhost and a bare LAN address cannot connect your phone to this server.

Later launches reuse your saved choices and open StartupBot on this computer.
Keep the terminal open: this is a foreground server, not a background
service. Ctrl-C stops the server without deleting saved work. Automatic
browser opening uses only the local address; it is skipped for SSH and
headless sessions, and can be disabled with \`--no-open\`.

\`\`\`sh
startupbot setup          # reconfigure AI and optional phone access; not a reset
startupbot --no-open      # do not open a browser
startupbot --local        # ignore saved remote access for this launch
startupbot --no-pair      # suppress phone prompts and invitations
startupbot pair           # another phone while the HTTPS server is running
startupbot sessions       # list devices; sessions revoke ID signs one out
startupbot serve          # no onboarding prompts; explicit remote flags for services
\`\`\`

Stop an existing server before reconfiguring or changing access mode.
\`--local\` preserves your saved choice for next time. \`--no-pair\` does not
turn off saved remote access; use \`--local\` for that on a new launch.
With a custom \`--data-dir\` or \`--port\`, keep using those options when
starting and pairing.

API services include OpenAI, OpenRouter, Groq, and compatible
endpoints.
API connections currently support chat only. Setup asks before a short,
potentially billable API test; native setup confirms sign-in, with model
access checked when you send a message. API billing is separate from
ChatGPT/Claude subscriptions. New API keys in config.json and managed
account credentials in tunnel-account.json are plaintext, not encrypted,
with owner-only permissions (0600 on Unix). Keep these files private.

Ctrl-C before saving AI setup leaves its pending OMB changes unapplied.
During the later phone step, it keeps the AI setup already saved and exits
without starting a server. Completed installs and sign-ins remain; run
\`startupbot setup\` to continue without deleting your data.

For a service, use \`serve --tunnel\` after \`login\` for managed HTTPS,
\`serve --tailscale\` for your tailnet, or your own reverse proxy. The
\`login\` command signs in to the hosted access service.
it does not start the tunnel itself.

Scripts, CI and other agents can drive a running workspace without a screen:
set a team up from a file, give a bot one job and wait until it and every
teammate it asked are done, and export what they made.

\`\`\`sh
startupbot team apply team.yaml
startupbot run "Room Lead" "Rehearse the launch of https://example.com" --export ./out
startupbot help run       # every verb: doctor, run, wait, send, export, events, team, engine, connect, mcp
\`\`\`

[Setup guide](https://github.com/tigerthong1102/MoonBot/blob/main/docs/cli-onboarding.md)
· [Scripts and CI](https://github.com/tigerthong1102/MoonBot/blob/main/docs/headless-cli.md)
· [Hosting guide](https://github.com/tigerthong1102/MoonBot/blob/main/docs/self-hosting.md)
`,
);
verifyEnginePayload(out);
console.log(`npm package assembled at ${out} (startupbot@${app.version})`);
