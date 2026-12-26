import { runSentinelCli } from "./sentinel/cli.ts";
import { runConfigCli } from "./config-cli.ts";
import { runPersistentCli } from "./persistent-cli.ts";

export const localCliCommands = new Map<string, (args: string[]) => number | Promise<number>>([
  ["texting", async args => (await import("./texting-cli.ts")).runTextingCli(args)],
  ["imessage", async args => (await import("./imessage/first-cli.ts")).runFirstMessageCli(args)],
  ["config", runConfigCli],
  ["sentinel", runSentinelCli],
  ["terminal", runPersistentCli],
]);
