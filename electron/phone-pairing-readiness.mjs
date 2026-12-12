export function phonePairingReadiness({ provision, persisted, waiting }) {
  let pending, failed = false;
  return async () => {
    if (persisted()) return true;
    // A timed-out macOS request can still be waiting for the user.
    if (!pending && failed && waiting()) return false;
    pending ??= provision().finally(() => {
      failed = !persisted();
      pending = undefined;
    });
    await pending;
    return persisted();
  };
}
