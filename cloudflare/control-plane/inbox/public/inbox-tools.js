function sameDate(date, value) {
  return date.toDateString() === value.toDateString();
}

export function formatDay(date, language, t) {
  const today = new Date();
  if (sameDate(date, today)) return t("chat.day.today");
  today.setDate(today.getDate() - 1);
  if (sameDate(date, today)) return t("chat.day.yesterday");
  return date.toLocaleDateString(language, { day: "numeric", month: "long", year: "numeric" });
}

const formats = new Map();
export function roomTime(date, language) {
  const today = sameDate(date, new Date());
  const key = language + (today ? "-time" : "-date");
  if (!formats.has(key)) {
    const options = today ? { hour: "2-digit", minute: "2-digit" } : { month: "short", day: "numeric" };
    formats.set(key, new Intl.DateTimeFormat(language, options));
  }
  return formats.get(key).format(date);
}

export function updateRows(list, rows) {
  const retained = new Set(rows);
  for (const child of Array.from(list.children)) if (!retained.has(child)) child.remove();
  let cursor = list.firstElementChild;
  for (const row of rows) {
    if (cursor === row) cursor = cursor.nextElementSibling;
    else list.insertBefore(row, cursor);
  }
}

export function roomAvatar(target, name, kind, language) {
  const words = name.trim().replace(/^@/, "").split(/\s+/);
  const initial = word => Array.from(word)[0] ?? "";
  target.textContent = (initial(words[0]) + (kind === "group" && words.length > 1 ? initial(words.at(-1)) : "")).toLocaleUpperCase(language);
  target.dataset.type = kind;
  target.dataset.tone = String(Array.from(name).reduce((sum, c) => sum + c.codePointAt(0), 0) % 4);
}

export function conversationTools({ el, t, icon, node, button, status, copyText, getLanguage, latest, fail }) {
  const history = el("history"), jump = el("jump-latest"), draft = el("draft");
  const bar = el("find-bar"), query = el("find-text");
  const nearEnd = () => history.scrollHeight - history.clientHeight - history.scrollTop < 18;
  let following = true, selected;

  function scroll() {
    following = nearEnd();
    jump.hidden = following;
  }
  function bottom() {
    history.scrollTop = history.scrollHeight;
    scroll();
  }
  history.addEventListener("scroll", scroll, { passive: true });
  new ResizeObserver(() => {
    if (following && bar.hidden) bottom();
    else scroll();
  }).observe(history);
  jump.onclick = async () => {
    try {
      closeFind();
      await latest();
      bottom();
    } catch (error) { fail(error); }
  };
  let lastWidth, lastValue;
  function resizeDraft(force = false) {
    const width = draft.clientWidth;
    if (!width || (!force && width === lastWidth && lastValue === draft.value)) return;
    lastWidth = width;
    lastValue = draft.value;
    const scroll = draft.scrollTop;
    draft.style.height = "auto";
    draft.style.height = draft.scrollHeight + "px";
    draft.scrollTop = draft.selectionEnd === draft.value.length ? draft.scrollHeight : scroll;
  }
  window.addEventListener("resize", () => { lastWidth = 0; resizeDraft(); });
  function resizeViewport() {
    if (!window.visualViewport || window.visualViewport.scale !== 1) return;
    document.body.style.height = window.visualViewport.height + "px";
    document.body.classList.toggle("compact", window.visualViewport.height < 480);
    document.body.style.top = window.visualViewport.offsetTop + "px";
  }
  window.visualViewport?.addEventListener("resize", resizeViewport);
  window.visualViewport?.addEventListener("scroll", resizeViewport);
  resizeViewport();

  function search(step = 0, reveal = true) {
    if (bar.hidden) return;
    const language = getLanguage();
    const term = query.value.trim().toLocaleLowerCase(language);
    const matches = [];
    for (const row of el("posts").querySelectorAll("[data-seq]")) {
      row.classList.remove("found");
      const content = row.querySelector("pre, .file-details strong, .voice-message strong");
      if (term && content?.textContent.toLocaleLowerCase(language).includes(term)) matches.push(row);
    }
    const count = matches.length;
    const old = matches.findIndex(row => row.dataset.seq === selected);
    const index = old === -1 ? count - 1 : (old + step + count) % count;
    el("find-count").textContent = count ? t("chat.find.position", { index:index + 1, count }) : term ? t("chat.find.noResults") : "";
    el("find-prev").disabled = el("find-next").disabled = !count;
    selected = matches[index]?.dataset.seq;
    if (!count) return;
    matches[index].classList.add("found");
    if (reveal) matches[index].scrollIntoView({ block:"center" });
  }
  function closeFind() {
    bar.hidden = true;
    query.value = "";
    selected = undefined;
    el("find").setAttribute("aria-expanded", "false");
    el("posts").querySelector(".found")?.classList.remove("found");
  }
  const more = el("composer-more"), extra = el("extra-tools");
  function closeExtra() { more.setAttribute("aria-expanded", "false"); }
  more.onclick = () => {
    const opened = more.getAttribute("aria-expanded") === "true";
    more.setAttribute("aria-expanded", String(!opened));
    if (!opened) extra.querySelector("button:enabled, select:enabled")?.focus({ preventScroll: true });
  };
  extra.addEventListener("click", event => {
    if (event.target.closest("button")) closeExtra();
  });
  extra.addEventListener("change", closeExtra);
  function openFind() {
    closeExtra();
    bar.hidden = false;
    el("find").setAttribute("aria-expanded", "true");
    query.focus();
    query.select();
    search();
  }
  el("find").onclick = () => bar.hidden ? openFind() : closeFind();
  el("find-close").onclick = () => { closeFind(); (more.offsetWidth ? more : el("find")).focus(); };
  query.oninput = () => { selected = undefined; search(); };
  el("find-prev").onclick = () => search(-1);
  el("find-next").onclick = () => search(1);
  bar.onkeydown = event => {
    if (event.key === "Enter" && event.target === query && !event.isComposing) {
      event.preventDefault();
      search(event.shiftKey ? 1 : -1);
    }
    if (event.key === "Escape") { event.preventDefault(); el("find-close").click(); }
  };
  document.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f" && history.getClientRects().length) {
      event.preventDefault();
      openFind();
    }
    if (event.key === "Escape" && more.getAttribute("aria-expanded") === "true") {
      closeExtra();
      more.focus();
    }
    const options = event.target.closest?.(".message-options[open]");
    if (options && event.key === "Escape") {
      options.open = false;
      options.querySelector("summary").focus();
    }
  });
  for (const event of ["pointerdown", "focusin"]) document.addEventListener(event, e => {
    if (!extra.contains(e.target) && !more.contains(e.target)) closeExtra();
    if (event === "focusin" && e.target === history) return;
    for (const open of el("posts").querySelectorAll(".message-options[open]")) {
      if (!open.contains(e.target)) open.open = false;
    }
  });

  function actions(row, post, expanded, remove) {
    const options = node("details", "");
    options.dir = document.documentElement.dir;
    options.className = "message-options";
    options.open = expanded;
    const toggle = node("summary", "");
    toggle.append(icon("more"));
    toggle.title = t("personalInbox.messageOptions");
    toggle.setAttribute("aria-label", toggle.title);
    const menu = node("div", "");
    const copy = button(t("chat.copyMessage"), async () => {
      options.open = false;
      toggle.focus({preventScroll:true});
      status(t(await copyText(post.body) === "copied" ? "chat.copyMessageDone" : "chat.copyMessageFailed"));
    });
    copy.prepend(icon("copy"));
    const quote = button(t("personalInbox.quote"), () => {
      if (draft.readOnly || el("compose").hidden) return;
      const excerpt = Array.from(post.body.trim().replace(/\s+/g, " ")).slice(0, 160).join("");
      const text = "> " + excerpt + (excerpt.length < post.body.trim().length ? "…" : "") + "\n";
      if (draft.value.length + text.length > draft.maxLength) return status(t("personalInbox.tooLarge"));
      options.open = false;
      draft.setRangeText(text, 0, 0, "preserve");
      draft.focus({preventScroll:true});
      draft.setSelectionRange(draft.value.length, draft.value.length);
      draft.dispatchEvent(new Event("input", {bubbles:true}));
    });
    quote.prepend(icon("quote"));
    if (!el("compose").hidden) menu.append(quote);
    menu.append(copy);
    if (remove) {
      remove.classList.add("error-text");
      menu.append(remove);
    }
    options.append(toggle, menu);
    const bubble = row.querySelector(".bubble");
    bubble.addEventListener("click", event => {
      if (event.target.closest("button, a, audio") || !matchMedia("(pointer: coarse)").matches ||
        !document.getSelection()?.isCollapsed) return;
      options.open = true;
    });
    let start;
    bubble.addEventListener("touchstart", event => {
      const touch = event.touches[0];
      start = event.touches.length === 1 && !event.target.closest("button, a, audio")
        ? { x: touch.clientX, y: touch.clientY } : null;
    }, { passive:true });
    bubble.addEventListener("touchmove", event => {
      if (!start || event.touches.length !== 1 || Math.abs(event.touches[0].clientY - start.y) > 26) start = null;
    }, { passive:true });
    bubble.addEventListener("touchend", event => {
      if (start && event.changedTouches[0].clientX - start.x > 64 && document.getSelection()?.isCollapsed) quote.click();
      start = null;
    }, { passive:true });
    options.onkeydown = event => {
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      options.open = true;
      const controls = [...menu.children];
      const active = controls.indexOf(event.target);
      const next = event.key === "Home" ? 0 : event.key === "End" ? controls.length - 1 :
        (active + (event.key === "ArrowUp" ? -1 : 1) + controls.length) % controls.length;
      controls[next].focus();
    };
    options.ontoggle = () => {
      if (!options.open) return;
      row.classList.toggle("menu-above", history.getBoundingClientRect().bottom - toggle.getBoundingClientRect().bottom < menu.offsetHeight + 8);
      menu.style.translate = "";
      const bounds = history.getBoundingClientRect(), rect = menu.getBoundingClientRect();
      const shift = Math.max(bounds.left + 8 - rect.left, Math.min(0, bounds.right - 8 - rect.right));
      menu.style.translate = shift + "px";
      menu.scrollIntoView({block:"nearest"});
    };
    row.append(options);
  }
  return {
    resizeDraft, actions, bottom, nearEnd,
    refresh: () => search(0, false),
    close() { closeExtra(); closeFind(); following = true; jump.hidden = true; },
  };
}
