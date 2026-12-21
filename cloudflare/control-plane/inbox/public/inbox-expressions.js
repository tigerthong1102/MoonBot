const emoji = [
  "😀","😄","😂","🤣","😊","🥰","😍","😘","🥹","🥳","😎","🤩","😉","🤗","😋","😜",
  "🙂","🙃","😅","🤔","🤭","😮","🥲","😭","🥺","😔","😤","😡","😴","🤯","🫡","🫶",
  "👍","👎","👏","🙌","🙏","👋","🤝","💪","👌","✌️","🤞","🫰","❤️","🧡","💛","💚",
  "💙","💜","🩷","💕","💯","🔥","✨","🎉","🎂","🎁","🌹","☕","🚀","💡","✅","⭐",
];
const png = /^data:image\/png;base64,[a-z0-9+/]+=*$/i;
export const stickerName = name => /^sticker-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.png$/i.test(name);

function thumbnail(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 10_000_000) return reject();
    const image = new Image();
    const src = URL.createObjectURL(file);
    image.onerror = () => { URL.revokeObjectURL(src); reject(); };
    image.onload = () => {
      URL.revokeObjectURL(src);
      try {
        const canvas = document.createElement("canvas");
        const scale = Math.min(1, 160 / Math.max(image.naturalWidth, image.naturalHeight));
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL("image/png");
        if (!png.test(data)) throw Error();
        resolve(data);
      } catch { reject(); }
    };
    image.src = src;
  });
}

function stickerFile(sticker) {
  const bytes = Uint8Array.from(atob(sticker.data.split(",")[1]), c => c.charCodeAt(0));
  return new File([bytes], sticker.name, { type: "image/png" });
}

export function expressionPicker({ el, t, icon, stageFiles, status, account, room }) {
  const toggle = el("emoji-toggle"), panel = el("expressions"), draft = el("draft");
  const library = el("stickers"), list = el("emoji-list"), files = el("sticker-file");
  let owner, stickers = [], recents = [], version = 0;

  const previews = new Map();
  function preview(sticker) {
    if (!previews.has(sticker)) previews.set(sticker, URL.createObjectURL(stickerFile(sticker)));
    return previews.get(sticker);
  }
  function releasePreviews() {
    for (const url of previews.values()) URL.revokeObjectURL(url);
    previews.clear();
  }
  function load() {
    if (owner === account()) return;
    releasePreviews();
    owner = account();
    stickers = [];
    recents = [];
    try {
      const saved = JSON.parse(localStorage.getItem("inbox.expressions." + owner));
      if (Array.isArray(saved?.stickers)) stickers = saved.stickers.filter(s => stickerName(s.name) && png.test(s.data)).slice(0, 12);
      if (Array.isArray(saved?.recents)) recents = saved.recents.filter(e => emoji.includes(e)).slice(0, 8);
    } catch {}
  }
  function save() {
    if (!owner || owner !== account()) return;
    try {
      localStorage.setItem("inbox.expressions." + owner, JSON.stringify({ stickers, recents }));
    } catch {}
  }
  function close() {
    toggle.setAttribute("aria-expanded", "false");
    panel.hidden = true;
  }
  function update() {
    el("stickers-tab").disabled = el("attach").disabled;
    if (toggle.disabled || (!library.hidden && el("attach").disabled)) close();
  }
  function select(custom) {
    library.hidden = !custom;
    list.hidden = custom;
    el("emoji-tab").setAttribute("aria-pressed", String(!custom));
    el("stickers-tab").setAttribute("aria-pressed", String(custom));
  }
  function drawStickers() {
    const grid = el("sticker-list");
    grid.replaceChildren();
    for (const [index, sticker] of stickers.entries()) {
      const row = document.createElement("div");
      const pick = document.createElement("button"), remove = document.createElement("button");
      pick.type = remove.type = "button";
      const image = new Image();
      image.src = preview(sticker);
      image.alt = t("personalInbox.stickers") + " " + (index + 1);
      pick.append(image);
      pick.onclick = () => {
        if (owner !== account() || el("attach").disabled) return;
        stageFiles([stickerFile(sticker)]);
        close();
        el("submit-post").focus({ preventScroll: true });
      };
      remove.setAttribute("aria-label", t("people.remove") + " · " + image.alt);
      remove.append(icon("close"));
      remove.onclick = () => {
        URL.revokeObjectURL(previews.get(sticker));
        previews.delete(sticker);
        stickers.splice(index, 1);
        save();
        drawStickers();
        el("new-sticker").focus();
      };
      row.append(pick, remove);
      grid.append(row);
    }
  }

  el("new-sticker").onclick = () => {
    if (stickers.length >= 12) return status(t("personalInbox.stickerLimit"));
    const selected = room(), viewer = account(), loadVersion = ++version;
    files.onchange = async () => {
      const file = files.files[0];
      files.value = "";
      if (!file) return;
      try {
        const data = await thumbnail(file);
        if (loadVersion !== version || account() !== viewer || selected !== room()) return;
        stickers.unshift({ name: "sticker-" + crypto.randomUUID() + ".png", data });
        save();
        drawStickers();
        el("sticker-list").querySelector("button")?.focus();
      } catch { if (viewer === account()) status(t("personalInbox.invalidSticker")); }
    };
    files.click();
  };
  function drawEmoji() {
    list.replaceChildren();
    for (const symbol of new Set([...recents, ...emoji])) {
      const choice = document.createElement("button");
      choice.textContent = symbol;
      choice.type = "button";
      choice.onclick = () => {
        if (toggle.disabled || owner !== account()) return;
        if (draft.value.length + symbol.length - (draft.selectionEnd - draft.selectionStart) > draft.maxLength) {
          status(t("personalInbox.tooLarge"));
          return;
        }
        draft.setRangeText(symbol, draft.selectionStart, draft.selectionEnd, "end");
        draft.dispatchEvent(new Event("input", { bubbles: true }));
        recents = [symbol, ...recents.filter(e => e !== symbol)].slice(0, 8);
        save();
        close();
        draft.focus({preventScroll:true});
      };
      list.append(choice);
    }
  }
  toggle.onclick = () => {
    if (!panel.hidden) return close();
    load();
    select(false);
    drawEmoji();
    drawStickers();
    toggle.setAttribute("aria-expanded", "true");
    panel.hidden = false;
    list.scrollTop = 0;
    el("emoji-tab").focus({preventScroll:true});
  };
  el("emoji-tab").onclick = () => select(false);
  el("stickers-tab").onclick = () => select(true);
  el("expressions-close").onclick = () => { close(); toggle.focus(); };
  panel.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      toggle.focus();
      return;
    }
    if (!list.contains(event.target)) return;
    const buttons = [...list.children], i = buttons.indexOf(event.target);
    const cols = buttons.filter(button => button.offsetTop === buttons[0].offsetTop).length;
    const direction = document.documentElement.dir === "rtl" ? -1 : 1;
    const step = { ArrowUp: -cols, ArrowDown: cols, ArrowRight: direction, ArrowLeft: -direction, Home: -i, End: buttons.length - i - 1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    buttons[i + step]?.focus();
  });
  for (const event of ["pointerdown", "focusin"]) document.addEventListener(event, e => {
    if (!panel.hidden && !panel.contains(e.target) && !toggle.contains(e.target)) close();
  });
  return {
    close, update,
    localPreview(name) {
      load();
      const sticker = stickers.find(s => s.name === name);
      return sticker && preview(sticker);
    },
    reset() {
      close();
      version++;
      releasePreviews();
      owner = undefined;
      recents = [];
      stickers = [];
      list.replaceChildren();
      el("sticker-list").replaceChildren();
    },
  };
}
