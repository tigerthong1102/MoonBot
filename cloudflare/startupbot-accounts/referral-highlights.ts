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
  // Use the light account palette in exported images, even in dark mode.
  const ink="#0a112b",accent="#354bae";
  ctx.fillStyle="#f8faff";
  ctx.fillRect(0,0,1080,1080);
  for (const [x,y,color] of [[0,660,"#c3f3ff"],[1080,430,"#e3dcff"]]) {
    const tint=ctx.createRadialGradient(x,y,0,x,y,590);
    tint.addColorStop(0,color);
    tint.addColorStop(1,"#f8faff00");
    ctx.fillStyle=tint;
    ctx.fillRect(0,0,1080,1080);
  }
  const center=656;
  const orbit=ctx.createLinearGradient(0,0,1080,0);
  orbit.addColorStop(0,"#39bfd9"); orbit.addColorStop(.5,"#3263dc"); orbit.addColorStop(1,"#6b47eb");
  ctx.save();
  ctx.translate(540,center);
  ctx.rotate(-.24);
  ctx.strokeStyle=orbit;
  for (const [radius,width,opacity] of [[660,2,.16],[571,3,.28],[490,4,.45]]) {
    ctx.lineWidth=width;
    ctx.globalAlpha=opacity;
    ctx.beginPath(); ctx.ellipse(0,0,radius,radius*.255,0,0,2*Math.PI); ctx.stroke();
  }
  ctx.restore();
  for (const [x,y,r,color] of [[155,666,11,"#29b9d9"],[933,552,8,"#6b47eb"]]) {
    ctx.fillStyle=color;
    ctx.beginPath(); ctx.arc(x,y,r,0,2*Math.PI); ctx.fill();
  }
  const write=(label,y,max,size,weight,color,direction=dir)=>{
    ctx.direction=direction;
    ctx.fillStyle=color; ctx.textAlign="center"; ctx.textBaseline="middle";
    do { ctx.font=weight+" "+size+"px system-ui, sans-serif"; size-=2; }
    while (ctx.measureText(label).width>max && size>20);
    ctx.fillText(label,540,y,max);
  };
  ctx.font="700 68px system-ui, sans-serif";
  const left=(1080-ctx.measureText("StartupBot").width-126)/2;
  ctx.direction="ltr";
  ctx.textBaseline="middle";
  ctx.fillStyle=ink;
  ctx.fillText("StartupBot",left+126,145);
  ctx.drawImage(logo,left,88,106,106);
  if (card.amount) {
    write(l.earned,277,920,46,550,"#465370");
    write(card.amount,374,930,108,750,accent);
  } else {
    const title=invite.title;
    const max=928;
    const measure=text=>ctx.measureText(text).width;
    ctx.font="700 78px system-ui, sans-serif";
    const cuts=Array.from(new Intl.Segmenter(undefined,{granularity:"word"}).segment(title),
      part=>part.index).filter(index=>index>0);
    if (measure(title)<=max*1.22 || !cuts.length) write(title,319,max,78,700,ink);
    else {
      const width=at=>Math.max(measure(title.slice(0,at).trim()),measure(title.slice(at).trim()));
      const at=cuts.reduce((best,i)=>width(i)<width(best) ? i : best);
      const size=Math.min(70,Math.floor(78*max/width(at)));
      write(title.slice(0,at).trim(),282,max,size,700,ink);
      write(title.slice(at).trim(),370,max,size,700,ink);
    }
  }
  // The PNG has four pixels per module, including its four-module quiet zone.
  // Keep an integer number of export pixels per module for every link length.
  const modules=qr.naturalWidth/4;
  const side=modules*Math.floor(386/modules);
  ctx.save();
  ctx.fillStyle="#fff";
  ctx.shadowColor="rgba(44,57,134,.13)";
  ctx.shadowOffsetY=14;
  ctx.shadowBlur=42;
  ctx.beginPath(); ctx.roundRect(540-side/2-12,center-side/2-12,side+24,side+24,44); ctx.fill();
  ctx.restore();
  ctx.imageSmoothingEnabled=false;
  ctx.drawImage(qr,Math.round(540-side/2),Math.round(center-side/2),side,side);
  write(card.link.replace(/^https:\/\//,""),953,944,46,650,accent,"ltr");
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
