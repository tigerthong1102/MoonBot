// Keep private instructions on this device. Only explicitly reviewed fields reach the worker.
export function draftMission(text, label) {
  text = text.trim().replace(/^@aitwin(?:\.[a-z0-9_-]+)?[,:]?\s+/i, "");
  const addresses = [...text.matchAll(/[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:^|(?<=\s))@[a-z][a-z0-9_-]{2,29}\b/gi)];
  if (addresses.length !== 1) return { target: "", message: "", followups: [] };
  const [address] = addresses;
  const subject = text
    .slice(address.index + address[0].length)
    .trim()
    .replace(/^[,:\s]+/, "");
  const quoted = Array.from(subject.matchAll(/["“]([^"”\n]+)["”]/g), (match) => match[1].trim());
  if (quoted.length && quoted.length <= 4)
    return { target: address[0], message: quoted[0], followups: quoted.slice(1) };
  const lines = subject
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.length > 1 && lines.length <= 4)
    return { target: address[0], message: lines[0], followups: lines.slice(1) };
  const normalized = subject.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("đ", "d");
  const football = /\b(football|soccer|da bong)\b/.test(normalized);
  const followups = [];
  if (/\b(what time|when|may gio|luc nao)\b/.test(normalized)) followups.push(label("taskWhen"));
  if (/\b(taxi|bus|xe gi|xe buyt|transport)\b/.test(normalized)) followups.push(label("taskTransport"));
  if (/\b(tickets?|ve)\b/.test(normalized)) followups.push(label("taskTicket"));
  return {
    target: address[0],
    message:
      football && /\b(today|this afternoon|chieu nay|chieu|hom nay)\b/.test(normalized)
        ? label("taskToday")
        : subject.replace(/^if (.+?) works(?: for (?:them|you))?[?.]?$/i, "Would $1 work for you?"),
    followups,
  };
}

export function installTwinMissions({ me, el, api, t, button, node, run, select, refresh, settings, roomName }) {
  const label = (key) => t("personalInbox." + key);
  const own = () => "@AITwin." + me()?.username;
  const home = el("my-twin"),
    attention = el("twin-attention");
  let tasks = [],
    modal,
    version = 0;
  function matches(value) {
    const prefix = value
      .trim()
      .split(/[\s,:]+/)[0]
      .toLowerCase();
    return !!me()?.username && (prefix === own().toLowerCase() || prefix === "@aitwin");
  }
  function update(rooms, current) {
    tasks = rooms.filter((r) => r.mission && r.mission.expires > Date.now());
    const waiting = tasks.filter((r) => r.mission.phase === "review");
    home.hidden = !me()?.username;
    home.querySelector("span").textContent = waiting.length
      ? label("taskReviewNeeded") + " (" + waiting.length + ")"
      : label("myTwin");
    home.classList.toggle("needs-owner", !!waiting.length);
    attention.hidden = !waiting.some((r) => r.id === current);
    attention.textContent = label("taskReviewNeeded");
  }
  const line = (title, field) => {
    const row = node("label", label(title));
    row.append(field);
    return row;
  };
  const area = (name, value = "", rows = 2) =>
    Object.assign(node("textarea", ""), { name, value, rows, maxLength: 500, dir: "auto" });
  async function open(initial = "", onSent) {
    const actor = me().id,
      session = ++version;
    const prefs = await api("twin-direct");
    if (actor !== me()?.id || session !== version) return;
    const dialog = (modal = node("dialog", ""));
    dialog.id = "twin-mission";
    dialog.setAttribute("aria-labelledby", "twin-mission-title");
    dialog.onclose = () => dialog.remove();
    const head = node("div", "");
    head.className = "preferences-head";
    const title = node("strong", own());
    title.id = "twin-mission-title";
    title.dir = "ltr";
    const close = button("×", () => dialog.close());
    close.setAttribute("aria-label", t("common.close"));
    head.append(title, close);
    const error = node("p", "");
    error.setAttribute("role", "alert");
    const action = async (payload) => {
      if (!dialog.open || actor !== me()?.id || session !== version || dialog.hasAttribute("aria-busy")) return;
      dialog.setAttribute("aria-busy", "true");
      let result;
      try {
        result = await api("twin-mission", { actor, ...payload });
      } catch (e) {
        error.textContent = label(
          e.message === "contact_unavailable"
            ? "contactMissing"
            : e.message === "rate_limited"
              ? "rateLimit"
              : "taskUnavailable",
        );
        error.scrollIntoView({ block: "center" });
        return;
      } finally {
        dialog.removeAttribute("aria-busy");
      }
      if (actor !== me()?.id || session !== version) return;
      if (payload.action === "start") onSent?.();
      dialog.close();
      if (payload.action === "stop") await refresh();
      else {
        el("filter").value = "";
        await select(result.id);
      }
    };
    dialog.append(head, error);
    for (const r of tasks) {
      const { phase, id, source } = r.mission;
      const card = node("section", "");
      const state = phase === "waiting" ? "taskWaiting" : phase === "done" ? "taskDone" : "taskReviewNeeded";
      card.append(node("strong", roomName(r)), node("small", label(state)));
      const view = button(label("openChat"), () => {
        dialog.close();
        return select(r.id);
      });
      if (phase === "review") {
        card.append(node("p", label("taskEscalated")));
        if (r.snippet && r.lastSeq === source) card.append(node("blockquote", r.snippet));
        const reply = area("reply");
        card.append(
          line("taskReply", reply),
          button(label("taskSend"), () => {
            if (!reply.value.trim()) return reply.focus();
            return action({ action: "reply", id, source, message: reply.value.trim() });
          }),
        );
      }
      card.append(
        view,
        button(label("taskStop"), () => action({ action: "stop", id })),
      );
      dialog.append(card);
    }
    if (!prefs.enabled || prefs.missions === "off") dialog.append(node("p", label("taskBlocked")));
    else {
      const compose = node("section", "");
      const text = area("instruction", initial, 3);
      text.maxLength = 1500;
      text.placeholder = label("taskExample");
      const draft = node("fieldset", "");
      const target = Object.assign(node("input", ""), {
        name: "recipient",
        dir: "ltr",
        maxLength: 254,
        autocomplete: "off",
        spellcheck: false,
        autocapitalize: "off",
      });
      const message = area("message"),
        follow = area("followups", "", 3),
        fare = area("fare", "", 1);
      follow.maxLength = 1502;
      const rates = node("details", "");
      const base = Object.assign(node("input", ""), {
        name: "base",
        type: "number",
        min: 0,
        max: 1e8,
        step: "0.01",
        inputMode: "decimal",
      });
      const perKm = Object.assign(node("input", ""), {
        name: "perKm",
        type: "number",
        min: 0.01,
        max: 1e7,
        step: "0.01",
        inputMode: "decimal",
      });
      const currency = Object.assign(node("input", ""), {
        name: "currency",
        maxLength: 3,
        placeholder: "VND",
        autocapitalize: "characters",
      });
      rates.append(
        node("summary", label("taxiTitle")),
        node("small", label("taxiNote")),
        line("taxiBase", base),
        line("taxiDistance", perKm),
        line("taxiCurrency", currency),
      );
      const send = button(label("taskSend"), () => {
        const recipient = target.value.trim();
        const followups = follow.value
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (!message.value.trim() || !recipient || followups.length > 3 || followups.some((s) => s.length > 500)) {
          error.textContent = label("taskIncomplete");
          error.scrollIntoView({ block: "center" });
          return;
        }
        let taxiRate;
        if (free && (base.value || perKm.value || currency.value)) {
          taxiRate = {
            base: base.valueAsNumber,
            perKm: perKm.valueAsNumber,
            currency: currency.value.trim().toUpperCase(),
          };
          if (
            !base.value ||
            !perKm.value ||
            !base.checkValidity() ||
            !perKm.checkValidity() ||
            !/^[A-Z]{3}$/.test(taxiRate.currency)
          ) {
            rates.open = true;
            error.textContent = label("taxiInvalid");
            error.scrollIntoView({ block: "center" });
            return;
          }
        }
        return action({
          action: "start",
          taxiRate,
          id: taskId,
          target: recipient,
          message: message.value.trim(),
          followups: free ? followups : [],
          fare: free ? fare.value.trim() : "",
        });
      });
      const taskId = crypto.randomUUID(),
        free = prefs.missions === "free";
      send.classList.add("twin-primary");
      draft.append(line("taskRecipient", target), line("taskFirst", message));
      if (free)
        draft.append(line("taskFollow", follow), line("taskFare", fare), rates, node("small", label("taskRules")));
      else draft.append(node("small", label("taskAsk")));
      draft.append(send);
      draft.hidden = true;
      text.oninput = () => {
        draft.hidden = true;
        error.textContent = "";
      };
      const preview = button(label("taskReview"), () => {
        const plan = draftMission(text.value, label);
        target.value = plan.target;
        message.value = plan.message;
        follow.value = plan.followups.join("\n");
        fare.value = base.value = perKm.value = currency.value = "";
        draft.hidden = false;
        draft.scrollIntoView({ block: "start" });
      });
      compose.append(line("taskGoal", text), node("small", label("taskPrivate")), preview, draft);
      dialog.append(compose);
    }
    dialog.append(
      button(label("taskSettings"), () => {
        dialog.close();
        return settings();
      }),
    );
    document.body.append(dialog);
    dialog.showModal();
  }
  home.onclick = attention.onclick = run(() => open());
  return {
    update,
    matches,
    reset() {
      ++version;
      modal?.close();
      tasks = [];
      attention.hidden = true;
    },
    open: (value, done) => open(value.replace(/^\s*@aitwin(?:\.[a-z0-9_-]+)?[,:]?\s*/i, ""), done),
    search(value) {
      if (!matches(value)) return null;
      const row = button(own() + " · " + label("myTwin"), () => this.open(value));
      row.classList.add("search-contact");
      return [row];
    },
  };
}
