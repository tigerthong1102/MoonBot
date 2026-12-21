// Modified for StartupBot.
export function postDesktopMutationToken(proc, token, companionToken, slog) {
  try {
    proc.postMessage({
      type: "openmausbot:desktop-mutation-token",
      token,
      companionToken,
    });
    return true;
  } catch (error) {
    slog(`desktop mutation capability sync failed: ${error?.message ?? error}`);
    return false;
  }
}
