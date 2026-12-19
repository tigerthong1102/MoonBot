// Modified for StartupBot.
/** The server's environment variable that turned a switch off for the server and every page of it. */
export type UsageDataForcedBy = "OMB_TELEMETRY" | "DO_NOT_TRACK";
export type DailyCheckinForcedBy = "OMB_DAILY_CHECKIN";
export type OffTheGridForcedBy = "OMB_OFF_THE_GRID";

/**
 * GET /api/config `privacy`. The server can block usage sharing, @devs feedback and remote website icons.
 * Desktop analytics also requires local consent. Off the grid preserves the saved choices.
 * The dailyCheckin fields are retained for compatibility with clients that understand them.
 */
export interface PrivacyStatus {
  offTheGrid?: boolean;
  offTheGridForcedBy?: OffTheGridForcedBy;
  usageDataChoice?: boolean;
  dailyCheckinChoice?: boolean;
  usageData: boolean;
  usageDataForcedBy?: UsageDataForcedBy;
  dailyCheckin: boolean;
  dailyCheckinForcedBy?: DailyCheckinForcedBy;
}

/** An absent config.json `privacy` does not force sharing off or grant local consent. */
export interface PrivacyConfig {
  offTheGrid?: boolean;
  usageData?: boolean;
  dailyCheckin?: boolean;
}

type Env = Record<string, string | undefined>;

const OFF = new Set(["0", "false", "off", "no"]);
const ON = new Set(["1", "true", "on", "yes"]);
const offValue = (value: string | undefined) => value !== undefined && OFF.has(value.trim().toLowerCase());
const onValue = (value: string | undefined) => value !== undefined && ON.has(value.trim().toLowerCase());
/** DO_NOT_TRACK (consoledonottrack.com): set to anything but empty, "0" or "false". */
const doNotTrack = (value: string | undefined) => value !== undefined && value.trim() !== "" && !offValue(value);

export function usageDataForcedBy(env: Env): UsageDataForcedBy | undefined {
  if (offValue(env.OMB_TELEMETRY)) return "OMB_TELEMETRY";
  if (doNotTrack(env.DO_NOT_TRACK)) return "DO_NOT_TRACK";
  return undefined;
}

/** DO_NOT_TRACK does not turn the check-in off: only OMB_DAILY_CHECKIN=0 does. */
export function dailyCheckinForcedBy(env: Env): DailyCheckinForcedBy | undefined {
  return offValue(env.OMB_DAILY_CHECKIN) ? "OMB_DAILY_CHECKIN" : undefined;
}

/** OMB_OFF_THE_GRID=1 holds Off the grid on for the server and every page of it. */
export function offTheGridForcedBy(env: Env): OffTheGridForcedBy | undefined {
  return onValue(env.OMB_OFF_THE_GRID) ? "OMB_OFF_THE_GRID" : undefined;
}

export function privacyStatus(config: PrivacyConfig | undefined, env: Env): PrivacyStatus {
  const usageForced = usageDataForcedBy(env), checkinForced = dailyCheckinForcedBy(env), gridForced = offTheGridForcedBy(env);
  const offTheGrid = Boolean(gridForced) || config?.offTheGrid === true;
  const usageDataChoice = config?.usageData !== false, dailyCheckinChoice = config?.dailyCheckin !== false;
  return {
    offTheGrid,
    ...(gridForced ? { offTheGridForcedBy: gridForced } : {}),
    usageDataChoice,
    dailyCheckinChoice,
    usageData: !offTheGrid && !usageForced && usageDataChoice,
    ...(usageForced ? { usageDataForcedBy: usageForced } : {}),
    dailyCheckin: !offTheGrid && !checkinForced && dailyCheckinChoice,
    ...(checkinForced ? { dailyCheckinForcedBy: checkinForced } : {}),
  };
}

export const PRIVACY_SETTINGS_PAGE = "privacy";
