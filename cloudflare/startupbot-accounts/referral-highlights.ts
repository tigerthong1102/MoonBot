export const highlightStyles = `
.ref-leaders { padding:21px }
.ref-leaders h2 { margin:0; font-weight:650; font-size:var(--title); overflow-wrap:anywhere }
.ref-leaders p { font-size:var(--detail); color:var(--muted); margin:5px 0 0 }
.ref-leaders ol { padding:0; margin:13px 0 0; list-style:none }
.ref-leaders li { display:flex; gap:10px; align-items:center; padding-block:10px; flex-wrap:wrap }
.ref-leaders li+li { border-top:1px solid var(--line) }
.ref-leaders li:last-child { padding-bottom:0 }
.ref-leaders ol[data-expanded=false] li:nth-child(n+4) { display:none }
.ref-leaders button { font-size:var(--detail); min-height:44px; margin-top:10px; width:100%; color:var(--accent) }
.ref-leaders button[hidden],.ref-leaders p:empty { display:none }
.ref-leaders .ref-alias { display:flex; gap:6px; align-items:center }
.ref-leaders .ref-identity { display:grid; flex:1 1 8rem; min-width:0; overflow-wrap:anywhere }
.ref-leaders .ref-identity bdi:last-child { font-size:.8125rem; color:var(--accent) }
.ref-leaders li strong { margin-inline-start:auto; font-variant-numeric:tabular-nums; font-size:var(--content) }
.ref-leaders li[data-mine=true] :is(strong,bdi) { color:var(--accent); font-weight:700 }
.ref-leaders li bdi { font-size:var(--detail); letter-spacing:.03em; color:var(--muted) }
.ref-leaders .ref-rank { width:30px; height:30px; border-radius:50%; display:grid; place-items:center;
  background:var(--soft); color:var(--accent); font-weight:650; font-variant-numeric:tabular-nums }
.ref-rank[data-rank="1"] { background:#ffefbd; color:#764600 }
.ref-rank[data-rank="2"] { background:#e6ebf3; color:#344259 }
.ref-rank[data-rank="3"] { background:#ffe6d4; color:#874017 }
@media(prefers-reduced-motion:no-preference) {
  .ref-leaders .ref-changed { animation:ref-earned 1.3s ease-out }
  @keyframes ref-earned { from { background-color:var(--confirmed-bg); transform:translateY(3px) } }
}
.ref-invite .ref-title { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap }
.ref-invite .ref-title button { color:var(--accent); font-weight:600; min-height:44px; margin-block:-3px; padding:6px 13px; border-radius:2rem; background:var(--soft) }
.referrals .ref-rule { display:block; color:var(--muted); font-size:var(--content); line-height:1.6; margin:0 }
.ref-balance .ref-results { border-color:var(--line); background:var(--soft); color:var(--accent); min-height:44px }
.ref-card { color:var(--ink); background:var(--panel); border:1px solid var(--line); border-radius:24px;
  width:min(424px,calc(100vw - 24px)); max-width:none; max-height:92dvh; padding:16px;
  box-shadow:0 24px 80px #030e382e; overflow-wrap:anywhere }
.ref-card::backdrop { background:#040c2a77; backdrop-filter:blur(5px) }
.ref-card header { margin:0 0 12px; padding:0; display:flex; align-items:center; justify-content:space-between; gap:8px }
.ref-card header button { border-radius:50%; flex:none; width:44px; height:44px; background:var(--soft); font-size:1.3rem; padding:0 }
.ref-card canvas { width:100%; display:block; border-radius:16px }
.ref-card p { font-size:var(--content); white-space:pre-line; user-select:text; line-height:1.55; margin:12px 2px }
.ref-card p:empty { display:none }
.ref-card footer { display:flex; flex-wrap:wrap; gap:8px; margin-top:14px }
.ref-card footer button { flex:1 1 120px; max-width:100%; overflow-wrap:anywhere }
@media (max-height:680px) {
  .ref-card { padding:12px; max-height:96dvh }
  .ref-card header { min-height:44px; margin:0 0 8px }
  .ref-card canvas { max-width:42dvh; margin-inline:auto }
  .ref-card p { line-height:1.42; font-size:.875rem; margin:8px 0 }
  .ref-card footer { margin-top:8px }
}
`;

export const referralHighlights = String.raw`
function showLeaderboard(panel, request, l, epoch, identified=false) {
  const block = el("section",undefined,"ref-leaders");
  const table = el("ol");
  const notice = el("p","…");
  const expand=button(l.more,()=>{
    const expanded=table.dataset.expanded!=="true";
    expand.setAttribute("aria-expanded",String(expanded));
    table.dataset.expanded=String(expanded);
    expand.textContent=expanded?l.back:l.more;
  },"quiet");
  expand.hidden=true;
  expand.setAttribute("aria-expanded","false");
  table.dataset.expanded="false";
  block.append(add(el("h2",identified ? l.earned : l.leaderboard),refIcon("rank")));
  if (!identified) block.append(el("p",l.anonymous));
  block.append(notice,table,expand);
  panel.append(block);
  let previous = new Map();
  const active = () => epoch===viewEpoch && block.isConnected;
  const refresh = async () => {
    if (!active()) return;
    if (!document.hidden) {
      try {
        const {leaders} = await request({action:identified ? "ownerLeaders":"leaders"});
        if (!active()) return;
        notice.textContent = !leaders ? l.unavailable : leaders.length ? "" : l.noLeaders;
        const next = new Map();
        const rows = (leaders || []).map(({rank, alias, mine, amount, email, source}) => {
          const row = el("li");
          row.dataset.mine = String(mine);
          const place = el("span",String(rank),"ref-rank");
          place.dataset.rank = String(rank);
          const name = el("bdi",email || (mine ? l.you : "••• "+alias.slice(-4)));
          if (!mine) name.dir = "ltr";
          const key = source || alias;
          next.set(key,amount);
          if (previous.size && previous.get(key)!==amount) row.classList.add("ref-changed");
          const display=source ? add(el("div",undefined,"ref-identity"),name,el("bdi",source)) :
            add(el("div",undefined,"ref-alias"),refIcon("user"),name);
          return add(row,place,display,el("strong",amount));
        });
        expand.hidden=rows.length<=3;
        table.replaceChildren(...rows);
        previous=next;
      } catch {
        if (!active()) return;
        expand.hidden=true;
        table.replaceChildren();
        notice.textContent=l.unavailable;
      }
    }
    if (active()) setTimeout(refresh,30000);
  };
  refresh();
}

// This canvas is built from an allowlist. It never captures the dashboard,
// masked recipients, the account address, balances or the leaderboard.
async function drawReferralCard(card, l, invite, dir) {
  const qr = new Image();
  qr.src = "data:image/png;base64,"+card.qr;
  const logo = document.querySelector(".brand img");
  await Promise.all([qr.decode(),logo.decode()]);
  const canvas = el("canvas");
  canvas.width=canvas.height=1080;
  const ctx=canvas.getContext("2d");
  const gradient=ctx.createLinearGradient(90,0,970,1080);
  gradient.addColorStop(0,"#091439"); gradient.addColorStop(.58,"#2437a5"); gradient.addColorStop(1,"#5631b9");
  ctx.fillStyle=gradient;
  ctx.fillRect(0,0,1080,1080);
  for (const [x,y] of [[-185,550],[1240,280]]) {
    for (let i=0;i<7;i++) {
      ctx.strokeStyle="rgba(164,215,255,.17)";
      ctx.lineWidth=2;
      ctx.beginPath(); ctx.arc(x,y,285+i*28,0,Math.PI*2); ctx.stroke();
    }
  }
  const write=(label,y,max,size,weight,color,direction=dir)=>{
    ctx.direction=direction;
    ctx.fillStyle=color; ctx.textAlign="center"; ctx.textBaseline="middle";
    do { ctx.font=weight+" "+size+"px system-ui, sans-serif"; size-=2; }
    while (ctx.measureText(label).width>max && size>20);
    ctx.fillText(label,540,y,max);
  };
  ctx.fillStyle="#fff";
  ctx.beginPath();ctx.roundRect(487,64,106,106,28);ctx.fill();
  ctx.drawImage(logo,494,71,92,92);
  write("StartupBot",224,900,60,700,"#fff","ltr");
  if (card.amount) {
    write(l.earned,343,936,46,500,"#d1e7ff");
    write(card.amount,453,940,118,750,"#fff");
  } else {
    // Balance the heading on two lines, keeping words and graphemes intact.
    ctx.font="700 62px system-ui, sans-serif";
    const title=invite.title;
    const measure=text=>ctx.measureText(text).width;
    const cuts=Array.from(new Intl.Segmenter(undefined,{granularity:"word"}).segment(title),
      part=>part.index).filter(index=>index>0);
    if (measure(title)<=932 || !cuts.length) write(title,395,932,62,700,"#fff");
    else {
      const width=at=>Math.max(measure(title.slice(0,at).trim()),measure(title.slice(at).trim()));
      const at=cuts.reduce((best,i)=>width(i)<width(best) ? i : best);
      const size=Math.min(62,Math.floor(62*932/width(at)));
      write(title.slice(0,at).trim(),353,932,size,700,"#fff");
      write(title.slice(at).trim(),437,932,size,700,"#fff");
    }
  }
  const side=qr.naturalWidth*2;
  ctx.fillStyle="#fff";
  ctx.beginPath(); ctx.roundRect(540-side/2-10,728-side/2-10,side+20,side+20,32); ctx.fill();
  ctx.imageSmoothingEnabled=false;
  ctx.drawImage(qr,540-side/2,728-side/2,side,side);
  write(card.link.replace(/^https:\/\//,""),982,944,43,600,"#fff","ltr");
  canvas.setAttribute("role","img");
  canvas.setAttribute("aria-label",[card.amount ? l.earned+" "+card.amount : invite.title,card.link].join(" · "));
  return canvas;
}

function shareInvitation(panel, request, data, l, results) {
  const label=results ? l.shareResults : l.share+" · QR";
  const launch=button(label,async ()=>{
    if (launch.disabled) return;
    launch.disabled=true;
    const dialog=el("dialog",undefined,"ref-card");
    dialog.setAttribute("aria-label",label);
    const close=button("×",()=>dialog.close(),"quiet");
    close.setAttribute("aria-label",data.invite.close);
    const status=el("p","…");
    status.setAttribute("role","status");
    dialog.append(add(el("header"),el("strong",label),close),status);
    panel.append(dialog);
    dialog.onclose=()=>{dialog.remove();launch.disabled=false;launch.focus();};
    dialog.showModal();
    try {
      const card=await request({action:"card",results});
      if (!dialog.open) return;
      if (card.link!==data.link || !!card.amount!==results) throw Error();
      const canvas=await drawReferralCard(card,l,data.invite,data.dir);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
      if (!dialog.open || !blob) throw Error();
      const text=results ? l.shareCopy.replace("{amount}",()=>card.amount) : data.invite.intro;
      const file=new File([blob],"StartupBot.png",{type:"image/png"});
      const caption=el("p");
      const link=el("bdi",card.link);
      link.dir="ltr";
      caption.append(text,el("br"),link);
      const save=button(l.download,()=>{
        const anchor=el("a");
        anchor.download=file.name;
        anchor.href=URL.createObjectURL(file);
        anchor.click();
        setTimeout(()=>URL.revokeObjectURL(anchor.href),60000);
      });
      const share=button(navigator.share ? l.share : l.copy,async()=>{
        if (share.disabled) return;
        share.disabled=true;
        status.textContent="";
        try {
          if (navigator.share) {
            const payload={text,url:card.link};
            if (navigator.canShare?.({...payload,files:[file]})) payload.files=[file];
            await navigator.share(payload);
          } else {
            await navigator.clipboard.writeText(card.link);
            status.textContent=l.copied;
          }
        } catch (e) {
          if (e.name!=="AbortError") status.textContent=navigator.share ? data.invite.shareFailed : l.copyFailed;
        } finally { share.disabled=false; }
      },"primary");
      status.textContent="";
      dialog.append(canvas,caption,add(el("footer"),save,share),status);
    } catch { status.textContent=l.unavailable; }
  },results ? "secondary ref-results" : "quiet");
  return launch;
}
`;
