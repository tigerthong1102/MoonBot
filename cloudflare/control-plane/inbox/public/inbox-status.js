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
