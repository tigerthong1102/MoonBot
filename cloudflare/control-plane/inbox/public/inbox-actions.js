import { documentKind, fileActions, showDocument } from "./inbox-documents.js";
import { t } from "./inbox-i18n.js";
import { requestDownload } from "./inbox-safety.js";

export function messageGestures(target, tap, menu) {
  let press, timer, suppressUntil = 0;
  function cancel() {
    clearTimeout(timer);
    press = null;
  }
  function open(x, y) {
    cancel();
    suppressUntil = performance.now() + 700;
    menu(x, y);
  }
  target.addEventListener("pointerdown", event => {
    cancel();
    suppressUntil = 0;
    if (event.target.closest("button:not(.photo-open):not([data-media]), a") || event.pointerType === "mouse" || !event.isPrimary || event.button !== 0) return;
    press = { x: event.clientX, y: event.clientY, id: event.pointerId };
    timer = setTimeout(() => open(press.x, press.y), 450);
  });
  target.addEventListener("pointermove", event => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancel();
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture", "pointerleave"]) target.addEventListener(type, event => { if (press?.id === event.pointerId) cancel(); });
  target.oncontextmenu = event => {
    event.preventDefault();
    if (event.pointerType !== "touch" || performance.now() >= suppressUntil) open(event.clientX, event.clientY);
  };
  target.onkeydown = event => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    const rect = target.getBoundingClientRect();
    open(rect.left + rect.width / 2, rect.top + rect.height / 2);
  };
  target.addEventListener("click", event => {
    if (performance.now() < suppressUntil) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  target.onclick = event => {
    if (!event.target.closest("button:not(.photo-open), a, audio")) tap(event);
  };
}

async function copyPixels(img) {
  const width = img.naturalWidth, height = img.naturalHeight;
  if (!width || !height || width * height > 16_777_216) throw Error("image_size");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").drawImage(img, 0, 0);
  const png = new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(Error("encode")), "image/png"));
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

export function messageActions({ copyText, el, icon, node, button, status, account, room, destinations, roomName, select, stageFiles, sendReferences, useSkill, deleteSelection }) {
  let active, restore, pending;
  const selected = new Set();
  const dialog = document.createElement("dialog");
  document.body.append(dialog);
  const toolbar = node("div", "");
  toolbar.className = "message-toolbar";
  toolbar.hidden = true;
  el("timeline").before(toolbar);
  const visible = item => item.row.isConnected && (item.saved || item.room === room()?.id) && item.owner === account();
  const canReply = () => !el("compose").hidden && !el("draft").readOnly;
  const close = () => {
    pending?.abort();
    pending = null;
    if (dialog.open) dialog.close();
    restore?.();
    restore = active = null;
    dialog.replaceChildren();
  };
  const protectControls = event => {
    if (!dialog.querySelector(".document-content")?.contains(event.target)) event.preventDefault();
  };
  dialog.onselectstart = protectControls;
  dialog.oncontextmenu = protectControls;
  dialog.oncancel = event => { event.preventDefault(); close(); };
  dialog.onclick = event => { if (event.target === dialog) close(); };
  function open(item, kind, label) {
    close();
    if (!visible(item)) return false;
    active = item;
    dialog.removeAttribute("style");
    dialog.className = "message-dialog " + kind;
    dialog.setAttribute("aria-label", label);
    return true;
  }
  function action(key, glyph, run) {
    const b = button(t(key), run);
    b.prepend(icon(glyph));
    return b;
  }
  function saveFile(item) {
    const key = matchMedia("(pointer: fine)").matches
      ? (item.img ? "native.context.saveImageAs" : "code.saveAsFile") : "attach.download";
    return action(key, "down", () => {
      close();
      if (!visible(item)) return;
      if (item.post.kind === "skill") requestDownload("SKILL.md", item.url + "?skill=1").click();
      else requestDownload(item.post.body, item.url).click();
    });
  }
  function view(item) {
    if (selected.size) return toggle(item);
    if (item.post.loadPrivate && !item.post.privateURL) return;
    if (item.post.kind === "file" && documentKind(item.post.body) && open(item, "document-viewer", item.post.body)) {
      pending = new AbortController();
      return showDocument({ dialog, item, icon, exit: action("common.close", "close", close), save: saveFile(item), signal: pending.signal });
    }
    if (item.target.classList.contains("unavailable")) {
      item.target.classList.remove("unavailable");
      item.target.replaceChildren(item.img);
      item.img.src = item.post.privateURL || item.url + "?preview=1";
      return;
    }
    if (!item.target.matches(".photo-open") || !item.img?.naturalWidth || !open(item, "photo-viewer", item.post.body)) return;
    const exit = action("common.close", "close", close);
    const frame = node("div", "");
    frame.className = "photo-zoom";
    frame.append(item.img);
    restore = () => item.target.append(item.img);
    messageGestures(frame, close, (x, y) => menu(item, x, y));
    dialog.append(frame, fileActions(item, icon), exit);
    dialog.showModal();
  }
  function pinKey() {
    return "inbox-message-pin:" + JSON.stringify([account(), room()?.id, room()?.afterSeq ?? 0]);
  }
  function pinned() {
    try { return sessionStorage.getItem(pinKey()); } catch { return null; }
  }
  function pin(item) {
    try {
      if (pinned() === String(item.post.seq)) sessionStorage.removeItem(pinKey());
      else sessionStorage.setItem(pinKey(), String(item.post.seq));
    } catch { status(t("personalInbox.settingsError"), true); }
    refresh();
  }
  function toggle(item) {
    if (selected.has(item)) selected.delete(item);
    else selected.add(item);
    item.row.classList.toggle("picked", selected.has(item));
    refresh();
  }
  function clearSelection() {
    for (const item of selected) item.row.classList.remove("picked");
    selected.clear();
  }
  function refresh() {
    if (active && !visible(active)) close();
    for (const item of selected) if (!visible(item)) selected.delete(item);
    toolbar.replaceChildren();
    if (selected.size) {
      const cancel = button(t("common.cancel"), () => { clearSelection(); refresh(); });
      toolbar.append(node("strong", String(selected.size)));
      if (canForward()) toolbar.append(action("trace.action.forward", "forward", () => forward([...selected])));
      if (deleteSelection) toolbar.append(action("common.delete", "trash", () => confirmDelete([...selected])));
      toolbar.append(action("common.copy", "copy", async () => {
        const text = [...selected].filter(visible).sort((a, b) => a.post.seq - b.post.seq).map(item => item.post.body).join("\n");
        if (text) status(t(await copyText(text) === "copied" ? "chat.copyMessageDone" : "chat.copyMessageFailed"));
      }), cancel);
    } else {
      const seq = pinned();
      const row = seq && el("posts").querySelector('[data-seq="' + CSS.escape(seq) + '"]');
      if (row) {
        toolbar.append(action("sidebar.section.pinned", "pin", () => row.scrollIntoView({ block: "center" })),
          action("chat.unpin", "close", () => pin({ post: { seq } })));
      }
    }
    toolbar.hidden = !toolbar.childElementCount;
  }
  function canForward() {
    return destinations().some(dest => dest.id !== room()?.id && dest.state === "active" && (!room()?.encrypted || dest.encrypted));
  }
  function forward(items) {
    const saved = items[0].saved;
    const privateOnly = !saved && room()?.encrypted;
    const title = t(saved ? "chat.preview.share" : "trace.action.forward");
    items.sort((a, b) => a.post.seq - b.post.seq);
    if (!open(items[0], "message-destinations", title)) return;
    dialog.append(node("strong", title));
    dialog.append(action("common.cancel", "close", close));
    const targets = destinations().filter(dest => dest.id !== items[0].room && dest.state === "active" &&
      (!privateOnly || dest.encrypted) && (!saved || !dest.encrypted) && dest.joinAs !== "twin" && !dest.muted &&
      (!dest.announcements || dest.admin || dest.isOwner));
    if (!targets.length) dialog.append(node("p", t("personalInbox.unavailable")));
    for (const dest of targets) {
      dialog.append(button(roomName(dest), async () => {
        if (pending || !items.every(visible)) return;
        if (!dest.encrypted || privateOnly) {
          // Select first, confirm once. Never open or stage a cloud file, and
          // keep the destination draft separate from the forwarded messages.
          const send = action("personalInbox.send", "send", async () => {
            if (!send.isConnected || !items.every(visible)) return;
            const latest = destinations().find(r => r.id === dest.id);
            if (latest?.state !== "active" || latest.encrypted !== dest.encrypted || latest.afterSeq !== dest.afterSeq) {
              close();
              return status(t("personalInbox.unavailable"), true);
            }
            const batch = items.map(({post, room}) => ({
              nonce: crypto.randomUUID(), body: post.body,
              ...(privateOnly ? {forwardPrivate:post.forwardPrivate, source:post.forwardPrivate ? post.seq : undefined}
                : {reference:{afterSeq:dest.afterSeq, source:saved ? {saved:post.seq} : {room, seq:post.seq}}}),
            }));
            if (privateOnly && items.some(item => !item.post.verified)) return;
            close();
            clearSelection();
            if (!privateOnly) sendReferences(dest, batch);
            await select(dest.id);
            if (privateOnly && account() === items[0].owner && room()?.id === dest.id &&
                room().afterSeq === dest.afterSeq && room().encrypted) sendReferences(dest, batch);
          });
          dialog.replaceChildren(node("strong", roomName(dest)), send,
            action("trace.action.back", "back", () => forward(items)), action("common.cancel", "close", close));
          send.focus();
          return;
        }
        // Private destinations still require a new envelope on the device.
        const controller = pending = new AbortController();
        try {
          const files = [], lines = [], work = new Map();
          let size = 0;
          for (const item of items) {
            if (item.post.kind === "skill") {
              const file = new File([item.post.body], "SKILL.md", { type:"text/markdown" });
              work.set(file, "skill");
              files.push(file);
              continue;
            }
            if (item.post.kind !== "file") { lines.push(item.post.body); continue; }
            size += item.post.fileSize;
            if (!Number.isFinite(size) || size > 100_000_000) throw Error("too_large");
            const response = await fetch(item.url, { signal: controller.signal, redirect: "error" });
            if (!response.ok || !items.every(visible)) throw Error("unavailable");
            const blob = await response.blob();
            const ext = item.post.body.split(".").pop().toLowerCase();
            const type = { jpg:"image/jpeg", jpeg:"image/jpeg", png:"image/png", webp:"image/webp", gif:"image/gif" }[ext];
            const file = new File([blob], item.post.body, { type: type || blob.type });
            if (file.name.endsWith(".plugin.json")) work.set(file, "plugin");
            files.push(file);
          }
          if (pending !== controller || !items.every(visible)) return;
          pending = null;
          close();
          await select(dest.id);
          if (account() !== items[0].owner || room()?.id !== dest.id) return;
          if (room().state !== "active" || (privateOnly && !room().encrypted) || !canReply() || (files.length && el("attach").disabled)) return status(t("personalInbox.unavailable"), true);
          const draft = el("draft");
          if (lines.length) {
            const text = [draft.value, ...lines].filter(Boolean).join("\n");
            if (text.length > draft.maxLength) return status(t("personalInbox.tooLarge"), true);
            draft.value = text;
            draft.dispatchEvent(new Event("input", { bubbles:true }));
          }
          if (files.length) stageFiles(files, work);
          draft.focus({ preventScroll:true });
        } catch (error) {
          if (!controller.signal.aborted) { close(); status(t(error.message === "too_large" ? "personalInbox.tooLarge" : "personalInbox.unavailable"), true); }
        } finally { if (pending === controller) pending = null; }
      }));
    }
    dialog.showModal();
  }
  function confirmDelete(items) {
    if (!items.length || !items.every(visible)) return;
    if (items.length > 200) return status(t("personalInbox.tooLarge"), true);
    const title = t(items.length === 1 ? "personalInbox.deleteOne" : "personalInbox.deleteMany", {count:items.length});
    if (!open(items[0], "message-delete", title)) return;
    const conversation = room(), body = node("div", ""), label = node("label", "");
    const all = items.every(item => item.canDeleteForEveryone);
    const box = node("input", "");
    box.type = "checkbox";
    box.checked = all;
    if (all) label.append(box, node("span", conversation.kind === "group" ? t("personalInbox.deleteAll") :
      t("personalInbox.deleteBoth", {name:roomName(conversation)})));
    else label.append(node("span", t("personalInbox.deleteMine")));
    const cancel = button(t("common.cancel"), close);
    cancel.autofocus = true;
    const confirm = button(t("common.delete"), async () => {
      if (!items.every(visible) || !confirm.isConnected) return close();
      const seqs = items.map(item => item.post.seq);
      close();
      await deleteSelection(conversation.id, seqs, all && box.checked);
      if (conversation.id === room()?.id && items[0].owner === account()) {
        if (seqs.includes(Number(pinned()))) sessionStorage.removeItem(pinKey());
        clearSelection();
        refresh();
      }
    });
    const buttons = node("div", "");
    buttons.append(cancel,confirm);
    body.append(node("strong", title), label, buttons);
    dialog.append(body);
    dialog.showModal();
  }
  function menu(item, x, y) {
    if (!open(item, "message-menu", t("personalInbox.messageOptions"))) return;
    document.getSelection()?.removeAllRanges();
    const run = fn => () => { close(); if (visible(item)) return fn(); };
    const list = node("div", "");
    list.className = "message-commands";
    if (canReply()) {
      const replies = node("div", "");
      replies.className = "message-replies";
      for (const emoji of ["👍","❤️","👎","🔥","🥰","👏","😁"]) {
        const b = button(emoji, run(() => item.reply(emoji)));
        b.setAttribute("aria-label", t("chat.reply") + " " + emoji);
        replies.append(b);
      }
      dialog.append(replies);
      if (item.post.verified && item.post.kind==="text" && window.startupbotPrivateTwin && item.post.body.length<=1000) {
        const draft=button("Draft with my AI Twin",run(async()=>{
          const input=el("draft"),before=input.value;
          const result=await window.startupbotPrivateTwin.draft({
            account:account(),room:item.room,title:roomName(room()),question:item.post.body,
          }).catch(()=>({error:true}));
          if (!visible(item) || !result) return;
          if (!result.answer) return status("Choose a local AI Twin model on this computer and enable replies.",true);
          if (!canReply() || before!==input.value || input.value.length+result.answer.length+1>input.maxLength)
            return status(t("personalInbox.unavailable"),true);
          input.value=(before ? before+"\n":"")+result.answer;
          input.dispatchEvent(new Event("input",{bubbles:true}));
          input.focus();
        }));
        draft.prepend(icon("skill"));
        list.append(draft);
      }
      list.append(action("chat.reply", "quote", run(() => item.reply(""))));
    }
    if (item.img?.naturalWidth && navigator.clipboard?.write && window.ClipboardItem) {
      list.append(action("attach.copyImage", "image", run(async () => {
        let copied = false;
        try { await copyPixels(item.img); copied = true; } catch {}
        if (visible(item)) status(t(copied ? "chat.copyMessageDone" : "chat.copyMessageFailed"));
      })));
    } else {
      list.append(action("chat.copyMessage", "copy", run(async () => {
        const copied = await copyText(item.post.body);
        if (visible(item)) status(t(copied === "copied" ? "chat.copyMessageDone" : "chat.copyMessageFailed"));
      })));
    }
    if (item.skill) list.append(action("personalInbox.saveSkill", "bookmark", run(() => useSkill(item.room, item.post.seq))));
    if ((item.post.kind === "file" && (!item.post.loadPrivate || item.post.privateURL)) || item.post.kind === "skill") list.append(saveFile(item));
    list.append(action(pinned() === String(item.post.seq) ? "chat.unpin" : "sidebar.bot.pin", "pin", run(() => pin(item))));
    if (canForward() && (!item.post.sealed || item.post.verified)) list.append(action("trace.action.forward", "forward", run(() => forward([item]))));
    list.append(action("trace.action.select", "select", run(() => toggle(item))));
    if (deleteSelection) {
      const remove = action("common.delete", "trash", run(() => confirmDelete([item])));
      remove.classList.add("error-text");
      list.append(remove);
    }
    dialog.append(list);
    dialog.showModal();
    const rect = dialog.getBoundingClientRect();
    dialog.style.left = Math.max(8, Math.min(x - 32, innerWidth - rect.width - 8)) + "px";
    dialog.style.top = Math.max(8, Math.min(y - 40, innerHeight - rect.height - 8)) + "px";
  }
  return {
    connect(row, post, reply, canDeleteForEveryone, skill) {
      const bubble = row.querySelector(".bubble");
      const target = bubble.querySelector(".photo-open") ?? bubble;
      if (target === bubble) bubble.tabIndex = 0;
      if (post.kind === "file" && (!post.loadPrivate || post.privateURL) && documentKind(post.body)) {
        bubble.classList.add("document-open");
        bubble.setAttribute("aria-label", t("attach.previewAria", { name: post.body }));
        bubble.setAttribute("aria-haspopup", "dialog");
        bubble.addEventListener("keydown", event => {
          if (event.target !== bubble || !["Enter", " "].includes(event.key)) return;
          event.preventDefault();
          view(item);
        });
      }
      target.setAttribute("aria-keyshortcuts", "Shift+F10");
      const item = { target, post, row, reply, canDeleteForEveryone, skill, owner: account(), room: room()?.id,
        img: target.querySelector("img"), url: post.privateURL || "/api/rooms/" + room()?.id + "/files/" + post.seq };
      messageGestures(target, () => view(item), (x, y) => menu(item, x, y));
      let start;
      if (target === bubble) {
        bubble.addEventListener("touchstart", event => {
          start = event.touches.length === 1 && !event.target.closest("button,a,audio") ? event.touches[0] : null;
        }, { passive:true });
        bubble.addEventListener("touchend", event => {
          const end = event.changedTouches[0];
          if (start && !dialog.open && end.clientX - start.clientX > 64 && Math.abs(end.clientY - start.clientY) < 26 && document.getSelection()?.isCollapsed) reply("");
          start = null;
        }, { passive:true });
      }
    },
    shareSaved(post, row) {
      forward([{saved:true, post, row, owner:account()}]);
    },
    refresh,
    reset() { pending?.abort(); pending = null; close(); clearSelection(); toolbar.hidden = true; toolbar.replaceChildren(); },
  };
}
