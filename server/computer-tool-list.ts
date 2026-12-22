/** The driver's config, recordings, updates, extensions, guide and diagnostics, the look of its agent cursor, and the
 * session read-backs it keeps for older callers. */
const DRIVER_UPKEEP: ReadonlySet<string> = new Set([
  "get_config", "set_config",
  "get_recording_state", "start_recording", "stop_recording",
  "check_for_update", "check_permissions", "health_report", "debug_window_info",
  "get_guide", "parse_visual_regions",
  "get_agent_cursor_state", "set_agent_cursor_enabled", "set_agent_cursor_motion", "set_agent_cursor_style", "set_agent_cursor_theme",
  "set_agent_cursor_badge",
  "get_session", "list_sessions", "get_session_state", "escalate_session",
]);

// A screen-control grant covers individual actions, never software installation or unattended batches.
const INSTALLERS: ReadonlySet<string> = new Set(["install_extension", "install_ffmpeg"]);
const BATCH_RUNNERS: ReadonlySet<string> = new Set(["run_steps", "run_script", "replay_trajectory"]);

/** Tools a newer driver added that nobody has reviewed for bots yet: a virtual display the agent creates and moves windows
 * onto (0.63, macOS), and a reduced-motion switch for the driver's own browser tab (0.63). */
const NOT_YET_REVIEWED: ReadonlySet<string> = new Set(["agent_display", "browser_motion_policy"]);

function drivesItsOwnBrowser(name: string): boolean {
  return name.startsWith("browser_") || name === "get_browser_state" || name === "page";
}

/** Whether a turn's computer lists this tool to the model: never the driver's upkeep or a tool not yet reviewed, and
 * beside the built-in browser not the driver's own browser either. */
export function listsComputerTool(name: string, besideBuiltInBrowser: boolean): boolean {
  return !DRIVER_UPKEEP.has(name) && !INSTALLERS.has(name) && !BATCH_RUNNERS.has(name) && !NOT_YET_REVIEWED.has(name) &&
    !(besideBuiltInBrowser && drivesItsOwnBrowser(name));
}

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

// Locked-screen input and typing without Cua’s tool-tag protection are outside the user grant.
function restrictedKeys(name: string): readonly string[] {
  if (name === "type_text") return ["locked_input", "literal"];
  if (name === "press_key") return ["locked_input"];
  return [];
}

export function localDriverTools(tools: unknown[]): unknown[] {
  return tools.flatMap((tool): unknown[] => {
    if (!object(tool) || typeof tool.name !== "string") return [tool];
    if (BATCH_RUNNERS.has(tool.name) || INSTALLERS.has(tool.name)) return [];
    const keys = restrictedKeys(tool.name);
    const schema = tool.inputSchema;
    if (!keys.length || !object(schema) || !object(schema.properties)) return [tool];
    const properties = { ...schema.properties };
    for (const key of keys) delete properties[key];
    return [{ ...tool, inputSchema: { ...schema, properties } }];
  });
}

export function localDriverRefusal(frame: unknown): string | undefined {
  if (!object(frame) || !object(frame.params) || typeof frame.params.name !== "string") return;
  const { name, arguments: args } = frame.params;
  if (INSTALLERS.has(name)) return "Screen access does not grant permission to install driver components.";
  if (BATCH_RUNNERS.has(name)) return "Call each computer action separately so it can be approved and checked.";
  if (object(args) && restrictedKeys(name).some((key) => Object.hasOwn(args, key))) {
    return "This computer only accepts ordinary keyboard input on an unlocked screen. Omit locked_input and literal.";
  }
}
