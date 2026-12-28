import { excerpt } from "./inbox-suggestions.js";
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

// Intl formatters retain the device zone from the time they were created.
export function deviceCalendar() {
  const now = new Date();
  return [new Intl.DateTimeFormat().resolvedOptions().timeZone, now.getTimezoneOffset(), now.toDateString()].join("/");
}

const formats = new Map();
let calendar;
export function roomTime(date, language, localCalendar = deviceCalendar(), includeClock = false) {
  if (calendar !== localCalendar) {
    formats.clear();
    calendar = localCalendar;
  }
  const today = sameDate(date, new Date());
  const key = language + (today ? "-time" : includeClock ? "-datetime" : "-date");
  if (!formats.has(key)) {
    const options = today ? {} : { month: "short", day: "numeric" };
    if (today || includeClock) Object.assign(options, { hour: "2-digit", minute: "2-digit" });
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

export function conversationTools({ el, t, status, getLanguage, latest, older, fail }) {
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
  const toggle = el("expand-draft"), compose = el("compose");
  function expand(value) {
    compose.classList.toggle("expanded", value);
    toggle.setAttribute("aria-expanded", String(value));
    toggle.title = t(value ? "sidebar.section.collapse" : "sidebar.section.expand", { name: t("chat.draftBlock.title") });
    toggle.setAttribute("aria-label", toggle.title);
  }
  function toggleDraft() {
    expand(!compose.classList.contains("expanded"));
    resizeDraft(true);
    draft.focus({ preventScroll: true });
  }
  toggle.onmousedown = event => event.preventDefault();
  toggle.onclick = toggleDraft;
  compose.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.isComposing && compose.classList.contains("expanded") &&
        event.target === draft && el("expressions").hidden) {
      event.preventDefault();
      toggleDraft();
    }
  });
  let lastWidth, lastValue;
  function resizeDraft(force = false) {
    const width = draft.parentElement.clientWidth;
    if (!width || (!force && width === lastWidth && lastValue === draft.value)) return;
    lastWidth = width;
    lastValue = draft.value;
    const scroll = draft.scrollTop;
    if (!draft.value) expand(false);
    if (!compose.classList.contains("expanded")) {
      draft.style.height = "auto";
      toggle.hidden = true;
      const style = getComputedStyle(draft);
      const textHeight = draft.scrollHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      if (textHeight > 2 * parseFloat(style.lineHeight) + 1) {
        toggle.hidden = false;
        expand(false);
      }
      draft.style.height = draft.scrollHeight + "px";
    }
    draft.scrollTop = draft.selectionEnd === draft.value.length ? draft.scrollHeight : scroll;
  }
  // Changing the draft height resizes this same box. Let WebKit finish
  // delivering the current measurements before writing the new height.
  let resizeFrame;
  new ResizeObserver(() => {
    if (resizeFrame || draft.parentElement.clientWidth === lastWidth) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = undefined;
      resizeDraft();
    });
  }).observe(draft.parentElement);
  window.addEventListener("resize", () => resizeDraft(true));
  function resizeViewport() {
    if (!window.visualViewport || window.visualViewport.scale !== 1) return;
    document.body.style.height = window.visualViewport.height + "px";
    document.body.classList.toggle("narrow-height", window.visualViewport.height < 320);
    const compact = window.visualViewport.height < 480;
    if (compact !== document.body.classList.contains("compact")) {
      document.body.classList.toggle("compact", compact);
      resizeDraft(true);
    }
    document.body.style.top = window.visualViewport.offsetTop + "px";
  }
  window.visualViewport?.addEventListener("resize", resizeViewport);
  window.visualViewport?.addEventListener("scroll", resizeViewport);
  resizeViewport();

  const suggestions = el("find-results");
  function dismissMatches() {
    suggestions.hidden = true;
    suggestions.replaceChildren();
  }
  function search(step = 0, reveal = true) {
    if (bar.hidden) return;
    if (step) dismissMatches();
    const language = getLanguage();
    const term = query.value.trim().normalize().toLocaleLowerCase(language);
    const matches = [];
    const texts = new Map();
    for (const row of el("posts").querySelectorAll("[data-seq]")) {
      row.classList.remove("found");
      const content = row.querySelector("pre, .file-details strong, .voice-message strong, [data-filename]");
      const text = content?.dataset.filename ?? content?.textContent;
      if (term && text?.normalize().toLocaleLowerCase(language).includes(term)) {
        matches.push(row);
        texts.set(row,text);
      }
    }
    const count = matches.length;
    if (!suggestions.hidden) {
      suggestions.replaceChildren(...matches.slice(-12).reverse().map(row => {
        const button = document.createElement("button");
        button.type = "button";
        const span = document.createElement("span");
        span.dir = "auto";
        excerpt(span,texts.get(row),term,language);
        button.append(span);
        const time = row.querySelector("time");
        if (time) {
          const stamp = document.createElement("time");
          stamp.textContent = time.textContent;
          button.append(stamp);
        }
        button.onclick = () => {
          if (!row.isConnected) return;
          selected = row.dataset.seq;
          dismissMatches();
          query.blur();
          search();
        };
        return button;
      }));
    }
    const old = matches.findIndex(row => row.dataset.seq === selected);
    const index = old === -1 ? count - 1 : (old + step + count) % count;
    el("find-count").textContent = count ? t("chat.find.position", { index:index + 1, count }) : term ? t("chat.find.noResults") : "";
    el("find-prev").disabled = el("find-next").disabled = !count;
    selected = matches[index]?.dataset.seq;
    if (!count) return;
    matches[index].classList.add("found");
    if (reveal) {
      const details = matches[index].querySelector?.("details.shared-skill");
      if (details) details.open = true;
      matches[index].scrollIntoView({ block:"center" });
    }
  }
  function closeFind() {
    dismissMatches();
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
  let scanning = false;
  async function scanHistory() {
    if (scanning || !older) return;
    scanning = true;
    try {
      while (!bar.hidden && query.value.trim() && !el("older").hidden) {
        const found = selected;
        if (!(await older())?.length || bar.hidden) break;
        search(0, !found);
      }
    } catch(error) { fail(error); }
    finally { scanning = false; }
  }
  query.oninput = () => {
    selected = undefined;
    suggestions.hidden = !query.value.trim();
    search();
    void scanHistory();
  };
  query.onclick = () => { if (query.value.trim()) { suggestions.hidden = false; search(0,false); } };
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
  });
  for (const event of ["pointerdown", "focusin"]) document.addEventListener(event, e => {
    if (!extra.contains(e.target) && !more.contains(e.target)) closeExtra();
  });

  function reply(post, emoji = "") {
    if (draft.readOnly || el("compose").hidden) return;
    const excerpt = Array.from(post.body.trim().replace(/\s+/g, " ")).slice(0, 160).join("");
    const text = "> " + excerpt + (excerpt.length < post.body.trim().length ? "…" : "") + "\n" + emoji;
    if (draft.value.length + text.length > draft.maxLength) return status(t("personalInbox.tooLarge"));
    draft.setRangeText(text, 0, 0, "preserve");
    draft.focus({preventScroll:true});
    draft.setSelectionRange(draft.value.length, draft.value.length);
    draft.dispatchEvent(new Event("input", {bubbles:true}));
  }

  return {
    resizeDraft, reply, bottom, nearEnd,
    reveal(term, seq) {
      dismissMatches();
      closeExtra();
      bar.hidden = false;
      el("find").setAttribute("aria-expanded", "true");
      query.value = term;
      selected = String(seq);
      search();
    },
    refresh: () => search(0, false),
    close() { expand(false); lastWidth = 0; closeExtra(); closeFind(); following = true; jump.hidden = true; },
  };
}
