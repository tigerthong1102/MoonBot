export function inboxStatus(element) {
  let timer, pollNotice = false;
  function show(text, persistent = false) {
    clearTimeout(timer);
    pollNotice = false;
    element.textContent = text;
    if (text && !persistent) timer = setTimeout(() => { element.textContent = ""; }, 4500);
  }
  return {
    show,
    interrupted(text) {
      if (element.textContent) return;
      show(text, true);
      pollNotice = true;
    },
    restored() {
      if (pollNotice) show("");
    },
  };
}

// Keep an open list in sync without rebuilding unchanged buttons under keyboard focus.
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
