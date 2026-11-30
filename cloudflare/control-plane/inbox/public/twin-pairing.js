export function installTwinPairing({ api, me, t, el }) {
  const panel = el("twin-pairing"),
    form = el("twin-pair-form"),
    review = el("twin-pair-review");
  const status = el("twin-pair-status"),
    list = el("twin-pair-active"),
    fingerprint = el("twin-pair-fingerprint");
  let candidate,
    timer,
    panelGeneration = 0,
    listGeneration = 0,
    inspection = 0;
  const clearInspection = () => {
    candidate = null;
    review.hidden = true;
    fingerprint.textContent = "";
    return ++inspection;
  };
  const reset = () => {
    panelGeneration++;
    clearTimeout(timer);
    clearInspection();
    form.reset();
    list.replaceChildren();
    status.textContent = "";
  };
  async function withAccount(work, isCurrent = () => true) {
    const owner = me()?.id,
      version = panelGeneration;
    if (!owner) return;
    const live = () => me()?.id === owner && panelGeneration === version && panel.open && isCurrent();
    if (!live()) return;
    const post = (data) => api("twin-pairing", { ...data, owner });
    try {
      await work({ owner, live, post });
    } catch {
      if (live()) status.textContent = t("personalInbox.pairError");
    }
  }
  async function refresh() {
    const version = ++listGeneration;
    return withAccount(
      async ({ owner, live }) => {
        const result = await api("twin-pairing");
        if (!live() || result.owner !== owner) return;
        clearTimeout(timer);
        const current = result.pairings.filter((pair) => pair.expires > result.now);
        if (current.length)
          timer = setTimeout(
            () => {
              list.replaceChildren();
              void refresh();
            },
            Math.max(1, Math.min(...current.map((pair) => pair.expires)) - result.now),
          );
        list.replaceChildren(
          ...current.map((pair) => {
            const li = document.createElement("li"),
              button = document.createElement("button");
            const key = document.createElement("code");
            li.dataset.pairingId = pair.id;
            key.dir = "ltr";
            key.textContent = pair.fingerprint;
            button.className = "ui-button";
            button.textContent = t("personalInbox.pairRevoke");
            button.onclick = () =>
              withAccount(async ({ owner: activeOwner, live: stillHere, post }) => {
                if (activeOwner !== owner || !list.contains(button)) return;
                await post({ action: "revoke", id: pair.id });
                if (stillHere()) status.textContent = t("personalInbox.pairRevoked");
                if (panel.open && me()?.id === owner) {
                  Array.from(list.children).find((row) => row.dataset.pairingId === pair.id)?.remove();
                  await refresh();
                }
              });
            li.append(key, " · ", new Date(pair.expires).toLocaleTimeString(), " ", button);
            return li;
          }),
        );
      },
      () => version === listGeneration,
    );
  }
  window.addEventListener("focus", () => {
    if (panel.open) {
      list.replaceChildren();
      void refresh();
    }
  });
  panel.ontoggle = () => {
    reset();
    if (panel.open) void refresh();
  };
  form.oninput = clearInspection;
  form.onsubmit = (event) => {
    event.preventDefault();
    const id = form.elements.ticket.value.trim();
    const version = clearInspection();
    void withAccount(
      async ({ owner, live, post }) => {
        const result = await post({ action: "inspect", id });
        if (!live() || result.owner !== owner || result.id !== id || form.elements.ticket.value.trim() !== id) return;
        candidate = result;
        fingerprint.textContent = result.fingerprint;
        review.hidden = false;
        status.textContent = "";
      },
      () => inspection === version,
    );
  };
  el("twin-pair-confirm").onclick = () => {
    const version = inspection;
    void withAccount(
      async ({ owner, live, post }) => {
        if (!candidate || candidate.owner !== owner || candidate.id !== form.elements.ticket.value.trim()) return;
        await post({ action: "confirm", id: candidate.id, fingerprint: candidate.fingerprint });
        if (live()) {
          reset();
          status.textContent = t("personalInbox.pairDone");
          await refresh();
        }
      },
      () => inspection === version,
    );
  };
  return reset;
}
