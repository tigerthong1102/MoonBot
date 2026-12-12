import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { posix } from "node:path";
import { resolveThroughLinks } from "./sentinel/paths.ts";
import { installedServerRelease } from "./installed-server-release.ts";

const { basename, dirname, join } = posix;

export function shellArg(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

export function unitArguments(text: string): string[] {
  const plist = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text);
  if (plist) return [...plist[1]!.matchAll(/<string>([\s\S]*?)<\/string>/g)].map((m) => m[1]!.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
  const exec = /^ExecStart=(.*)$/m.exec(text)?.[1];
  return exec ? [...exec.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)]
    .map((m) => m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1").replace(/%%/g, "%").replace(/\$\$/g, "$") : m[2]!) : [];
}

function forkManifest(script: string): string | undefined {
  if (!posix.isAbsolute(script) || realpathSync(script) !== script) return;
  const release = installedServerRelease(script);
  if (release && [join(release.packageRoot, "cli.js"), join(release.packageRoot, "dist-server/openmausbot.js")].includes(script)) return join(release.packageRoot, "package.json");
  if (!script.endsWith("/server/openmausbot.ts")) return;
  const manifest = join(dirname(dirname(script)), "package.json");
  const pkg = JSON.parse(regularFile(manifest));
  if (pkg.private === true && pkg.desktopName === "ai.startupbot.desktop" && pkg.repository?.url === "https://github.com/tigerthong1102/MoonBot.git") return manifest;
}

function regularFile(path: string): string {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 128 * 1024) throw Error("Unexpected service file");
  return readFileSync(path, "utf8");
}

export function legacyUnitManifest(text: string, dataDir: string, out?: string): string | undefined {
  const args = unitArguments(text);
  const at = args[1] === "--experimental-strip-types" ? 3 : 2;
  const hasArg = (option: string, value: string) => args.indexOf(option) > at && args.indexOf(option) === args.lastIndexOf(option) && args[args.indexOf(option) + 1] === value;
  if (args[at] !== (out ? "sentinel" : "serve") || !hasArg("--data-dir", dataDir) || (out && !hasArg("--out", out))) return;
  return forkManifest(args[at - 1]!);
}

interface LegacyMigration { cleanup: string[]; gate?: string; blocked?: string }

export function activateWithLegacy(legacy: LegacyMigration, commands: string[]): string[] {
  if (legacy.blocked) return [];
  if (!legacy.gate) return commands;
  return [`${legacy.gate} && {`, ...commands.map((command, i) => `  { ${command}; }${i < commands.length - 1 ? " &&" : ""}`), "}"];
}

/** Older releases wrote the source file beside the data or Sentinel output before the operator installed it. */
export function legacyCleanup(platform: "linux" | "darwin", files: string[], dataDir: string | undefined, out?: string, expectedTimer?: string): LegacyMigration {
  const preserve = "printf '%s\\n' 'Existing legacy service preserved. Its StartupBot installation could not be verified.'";
  const reason = `StartupBot activation paused. Inspect ${files[0]} for the selected workspace ${dataDir}${out ? ` and Sentinel output ${out}` : ""}. Stop and move the old service using its original installer, or choose a separate workspace, then rerun this command.`;
  const conflict = `printf '%s\\n' ${shellArg(reason)}`;
  const unknown = { cleanup: [preserve], blocked: reason };
  if (!dataDir) return { cleanup: [] };
  const source = out ?? dataDir;
  let found = false;
  try {
    for (const file of files) {
      try { lstatSync(file); found = true; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    if (!found) {
      const absent = files.map(path => `[ ! -e ${shellArg(path)} ] && [ ! -L ${shellArg(path)} ]`);
      if (platform === "darwin") {
        const label = basename(files[0]!, ".plist");
        absent.push(`{ status=0; launchctl print gui/$(id -u)/${label} >/dev/null 2>&1 || status=$?; [ "$status" = 113 ]; }`);
      } else {
        const ctl = out ? "systemctl --user" : "systemctl";
        for (const file of files) {
          const unit = basename(file);
          absent.push(`[ "$(${ctl} show -p LoadState --value ${unit})" = not-found ] && [ "$(${ctl} show -p ActiveState --value ${unit})" = inactive ]`);
        }
      }
      return { cleanup: [], gate: `if ${absent.join(" && ")}; then true; else ${conflict}; false; fi` };
    }
    const contents = files.map(file => regularFile(file));
    const args = unitArguments(contents[0]!);
    function differentPath(option: string, selected: string): boolean {
      const at = args.indexOf(option), previous = args[at + 1];
      return at >= 0 && at === args.lastIndexOf(option) && !!previous && !/[$%]/.test(previous) && posix.isAbsolute(previous) && resolveThroughLinks(previous) !== resolveThroughLinks(selected);
    }
    const hash = platform === "darwin" ? "shasum -a 256" : "sha256sum";
    const fingerprint = (file: string, text: string) => {
      const path = shellArg(file), digest = createHash("sha256").update(text).digest("hex");
      return `[ ! -L ${path} ] && [ "$(${hash} < ${path} | cut -d ' ' -f 1)" = ${digest} ]`;
    };
    const checks = files.map((file, i) => fingerprint(file, contents[i]!));
    const separate = differentPath("--data-dir", dataDir) && (!out || differentPath("--out", out));
    if (!separate) {
      if (files.some((file, i) => regularFile(join(source, basename(file))) !== contents[i])) return unknown;
      if (expectedTimer && contents[1] !== expectedTimer) return unknown;
      if (platform === "darwin" && !contents[0]!.includes(`<key>Label</key>\n\t<string>${basename(files[0]!, ".plist")}</string>`)) return unknown;
      if (platform === "linux" && contents[0]!.match(/^ExecStart=/gm)?.length !== 1) return unknown;
      const manifest = legacyUnitManifest(contents[0]!, dataDir, out);
      if (!manifest) return unknown;
      checks.push(fingerprint(manifest, regularFile(manifest)));
    }
    const prefix = platform === "linux" && !out ? "sudo " : "";
    let stop: string;
    if (platform === "linux") {
      const ctl = out ? "systemctl --user" : "systemctl";
      for (const path of files) {
        const unit = basename(path);
        checks.push(`[ "$(${ctl} show -p FragmentPath --value ${unit})" = ${shellArg(path)} ]`,
          `{ overrides=$(${ctl} show -p DropInPaths --value ${unit}) && [ -z "$overrides" ]; }`);
      }
      stop = out ? `${ctl} disable --now ${basename(files[1]!)} && ${ctl} stop ${basename(files[0]!)}` : `sudo systemctl disable --now ${basename(files[0]!)}`;
    } else {
      const target = `gui/$(id -u)/${basename(files[0]!, ".plist")}`;
      const lookup = `launchctl print ${target}`, path = shellArg(files[0]!);
      // launchctl returns 113 when this exact registration is absent. Other failures preserve the file.
      checks.push(`{ if listing=$(${lookup} 2>/dev/null); then loaded=1; [ "$(printf '%s\\n' "$listing" | sed -n 's/^[[:space:]]*path = //p' | head -n 1)" = ${path} ]; else status=$?; loaded=0; [ "$status" = 113 ]; fi; }`);
      stop = `{ [ "$loaded" = 0 ] || launchctl bootout gui/$(id -u) ${path}; }`;
    }
    if (separate) return { cleanup: [preserve], gate: `if ${checks.join(" && ")}; then ${preserve}; else ${conflict}; false; fi` };
    const guard = `if ${checks.join(" && ")}; then ${stop} && ${prefix}rm -f ${files.map(shellArg).join(" ")}; else`;
    return { cleanup: [`${guard} ${preserve}; fi`], gate: `${guard} ${conflict}; false; fi` };
  } catch { return unknown; }
}
