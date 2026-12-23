type Device = Pick<Navigator, "platform" | "userAgent" | "maxTouchPoints"> & {
  userAgentData?: { platform?: string; mobile?: boolean };
};

// Treat platform hints as suggestions only. The user always chooses the package.
export function suggestedPlatform({userAgent: ua, platform, maxTouchPoints, userAgentData: hints}: Device) {
  const os = hints?.platform || platform || "";
  if (/^(iOS|iPhone|iPad|iPod)/i.test(os) || /iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(os) && maxTouchPoints > 1)) return "iOS";
  if (os === "Android" || /Android/i.test(ua)) return "Android";
  if (/CrOS|Windows Phone|Mobile|X11.*Linux (?:arm|aarch)/i.test(ua) ||
      /Android|Chrome OS|Linux (?:arm|aarch)/i.test(os) || /Linux (?:arm|aarch)/i.test(platform) || hints?.mobile) return null;
  if (/^Mac/i.test(os)) return "macOS";
  if (/^Win/i.test(os)) return "Windows";
  if (/Linux/i.test(os)) return "Linux";
  if (/Macintosh/.test(ua)) return "macOS";
  if (/Windows NT/.test(ua)) return "Windows";
  if (/Linux/.test(ua)) return "Linux";
  return null;
}
