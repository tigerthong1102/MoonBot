const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export function historyQuery(url) {
  const keys = [...url.searchParams.keys()];
  const {thread, before, photo} = Object.fromEntries(url.searchParams);
  if (!keys.length) return {};
  if (photo && keys.length===1 && photo.endsWith(".jpg") && uuid.test(photo.slice(0,-4))) return {photo};
  if (!uuid.test(thread) || keys.length !== (before ? 2 : 1)) return null;
  if (before && !uuid.test(before.replace(/-answer$/, ""))) return null;
  return before ? {thread,before} : {thread};
}

// Never forward tool calls, prompts, provider credentials, usage or routing state.
export function transcriptPage(rows, more) {
  const messages = rows.filter(m=>m.kind==="text" && ["user","bot"].includes(m.role))
    .map(m=>({id:m.id,role:m.role,text:m.text,at:m.at,
      ...(m.from?.name && {name:m.from.name}),
      ...(m.webGallery?.names?.length && {photos:m.webGallery.names})}));
  return {messages, ...(more && rows.length && {before:rows[0].id})};
}

// Never accept a caller-selected account, credential, provider, quote or restore policy.
export function transcriptReply(input) {
  if (input?.consent !== true || typeof input.prompt !== "string" || !input.prompt.trim() ||
      new TextEncoder().encode(input.prompt).length > 8192 ||
      ![input.thread,input.id,input.last].every(id=>typeof id==="string" && uuid.test(id))) return null;
  const {thread,id,last,prompt}=input;
  return {thread,id,last,prompt,consent:true};
}
