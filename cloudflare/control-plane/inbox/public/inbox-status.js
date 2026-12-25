export function inboxStatus(element) {
  let timer, reconnectTimer, pollNotice = false;
  function show(text, persistent = false) {
    clearTimeout(timer);
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    pollNotice = false;
    element.textContent = text;
    if (text && !persistent) timer = setTimeout(() => { element.textContent = ""; }, 4500);
  }
  return {
    show,
    reconnecting(text) {
      // One missed background read is common when switching networks. Never
      // ask the user to repeat a write, or erase a foreground action result.
      if (pollNotice || reconnectTimer !== undefined) return;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        if (!element.textContent) {
          show(text, true);
          pollNotice = true;
        }
      }, 3200);
    },
    interrupted(text) {
      if (element.textContent) return;
      show(text, true);
      pollNotice = true;
    },
    restored() {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      if (pollNotice) show("");
    },
  };
}

export function blockedPeopleSync({ current, open, read, render }) {
  let latest = 0, shown;
  return async function refreshBlocked() {
    const account = current();
    if (!account || !open()) return;
    const request = ++latest;
    const { people } = await read();
    if (request !== latest || account !== current() || !open()) return;
    const signature = JSON.stringify(people);
    if (shown?.account === account && shown.signature === signature) return;
    render(people);
    shown = { account, signature };
  };
}

export async function readInboxProfile(read) {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    try {
      return await read(controller.signal);
    } catch (error) {
      const transient = error.name === "TypeError" || controller.signal.aborted || [502, 503, 504].includes(error.status);
      if (attempt || !transient) throw error;
    } finally { clearTimeout(timer); }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
}
