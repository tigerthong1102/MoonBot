// Only route an opaque UUID. A deep link never selects an account or accepts a request.
export function inboxRoomLink(input) {
  if (typeof input !== "string") return null;
  return /^(?:openmausbot|startupbot):\/\/messages\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(input)?.[1].toLowerCase() ?? null;
}

export function incomingInboxLinks({ launch, ready, open, reveal }) {
  let pending = launch.map(inboxRoomLink).find(Boolean);
  const deliver = () => {
    if (!pending || !ready()) return;
    const room = pending;
    pending = null;
    void open(room).catch(() => console.error("Messages could not open the invitation"));
  };
  function receive(input) {
    const room = inboxRoomLink(input);
    if (!room) return false;
    pending = room;
    reveal();
    deliver();
    return true;
  }
  return { receive, deliver };
}

export function desktopInboxLinks(launch, reveal, window, inbox) {
  return incomingInboxLinks({
    launch, reveal,
    ready() {
      const win = window();
      return !!win && !win.isDestroyed() && !win.webContents.isLoadingMainFrame() && !!inbox().origin();
    },
    open: room => inbox().open(false,room),
  });
}
