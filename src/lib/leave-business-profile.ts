export function leaveBusinessProfile(root: ParentNode | null, proceed: () => void) {
  const editor = root?.querySelector("[data-profile-editor]");
  if (!editor) return proceed();
  const request = new CustomEvent("startupbot:leave-profile", { cancelable: true, detail: proceed });
  if (editor.dispatchEvent(request)) proceed();
}

export function watchProfileLinks(accepts: (hash: string) => boolean, select: (hash: string | null) => void) {
  const { location, history } = window;
  let revision = 0;
  let previous = accepts(location.hash) ? "" : location.hash;
  function navigate(event?: HashChangeEvent) {
    if (event?.newURL && event.newURL !== location.href) return;
    const ticket = ++revision;
    const { hash, pathname, search } = location;
    if (!accepts(hash)) {
      previous = hash;
      if (event) select(null);
      return;
    }
    const panel = window.document?.querySelector("[data-settings-sheet]");
    const editor = panel?.querySelector("[data-profile-editor]");
    if (!editor) {
      previous = "";
      select(hash);
      return;
    }
    const oldHash = event?.oldURL ? new URL(event.oldURL).hash : previous;
    if (!accepts(oldHash)) previous = oldHash;
    const path = pathname + search;
    history.replaceState(history.state, "", path + previous);
    const restored = location.href;
    select(null);
    leaveBusinessProfile(panel, () => {
      if (ticket !== revision || !editor.isConnected || location.href !== restored) return;
      revision++;
      previous = "";
      history.replaceState(history.state, "", path + hash);
      select(hash);
    });
  }
  navigate();
  window.addEventListener("hashchange", navigate);
  return () => {
    revision++;
    window.removeEventListener("hashchange", navigate);
  };
}
