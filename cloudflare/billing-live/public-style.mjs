export const styles = `
:root{color-scheme:light dark;--paper:#fff;--ink:#17191b;--soft:#f4f5f6;--quiet:#575e66;--line:#dfe2e5;--gem:#136553}
*{box-sizing:border-box}
body{margin:0;font:15px/1.48 -apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif;color:var(--ink);background:var(--paper)}
a,button,summary{color:inherit;cursor:pointer;text-underline-offset:3px;touch-action:manipulation}
a:not(:hover){text-decoration:none}
:focus-visible{outline:3px solid #2189e6;outline-offset:3px}
header,footer,nav,.brand,.title,.row,.btn,article h2{display:flex;align-items:center}
header,.title,.row{justify-content:space-between}
header{min-height:68px;flex-wrap:wrap;gap:6px 12px;padding:6px 0;border-bottom:1px solid var(--line)}
.brand{gap:9px;font-size:20px;letter-spacing:-.7px;font-weight:690}
header:has(nav){container-type:inline-size;display:grid;grid-template-columns:minmax(max-content,1fr) auto minmax(max-content,1fr)}
#language{justify-self:end;min-height:44px}
@container (max-width:32em){
 nav{grid-row:2;grid-column:1/-1;justify-self:center;max-width:100%}
 #language{grid-row:1;grid-column:3}
}
nav{padding:4px;background:var(--soft);border-radius:26px;min-width:0}
nav a{padding:8px 20px;display:grid;place-items:center;text-align:center;min-height:44px;min-width:0;overflow-wrap:anywhere;border-radius:22px;font-size:14px;font-weight:550;color:var(--quiet)}
nav a[aria-current]{background:var(--paper);color:var(--ink);box-shadow:0 1px 4px #0002}
#language{font-size:14px;padding:10px 0}
.wrap{width:min(1160px,93%);margin:auto}
h1,h2,h3,p{margin:0}
h1{margin:24px 0 0}h1:focus{outline:none}.title{flex-wrap:wrap;margin:2px 0 12px;gap:12px}main:has(#catalog[hidden]){max-width:680px;margin:auto}
h1{font-size:clamp(25px,2.7vw,34px);line-height:1.22;letter-spacing:-.038em;font-weight:650}
.sub{font-size:14px;color:var(--quiet);margin-top:6px}
.tag{display:inline-block;font-size:13px;border-radius:20px;padding:6px 13px;background:var(--soft);font-weight:550}
section{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
article{container-type:inline-size;overflow-wrap:anywhere;border-radius:21px;border:1px solid var(--line);padding:19px 20px;display:flex;flex-direction:column;gap:8px}
article h2{gap:9px;font-size:19px;font-weight:640;letter-spacing:-.45px}
.orbit{width:25px;height:25px;color:var(--gem)}
b{font-size:36px;font-weight:615;line-height:1.16;letter-spacing:-1.6px}
small,.cap,p,footer{color:var(--quiet);font-size:14px}
.cap{margin:0 0 6px}
button,.btn{font:inherit;font-size:14px;font-weight:580;min-height:42px;border-radius:32px;padding:8px 13px;border:0;justify-content:center;gap:6px;background:var(--soft)}
.planTitle{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:1px 8px}
.planTitle .price{grid-column:2;grid-row:1/3;display:grid;justify-items:end;line-height:1.15}
.planTitle small{font-size:12px}
@container (max-width:13em){
 .planTitle{grid-template-columns:minmax(0,1fr);gap:5px}
 .planTitle .price{grid-column:1;grid-row:auto;display:flex;align-items:baseline;flex-wrap:wrap;gap:4px}
}
.planTitle .cap{margin:0;align-self:start}
.planActions{display:grid;grid-template-columns:minmax(0,1fr) 44px;gap:8px;margin-top:4px}
.choice{text-align:center}
.choice.muted{background:var(--soft);color:var(--quiet);border-color:transparent}
.current{border-color:var(--accent)}
.compareAction{display:grid;place-items:center;color:var(--accent);padding:0}
.compareAction:hover,.choice.muted:hover{box-shadow:inset 0 0 0 1px var(--accent)}
article .choice.primary,.btn{background:var(--ink);color:var(--paper)}
@media(hover:hover) and (pointer:fine){a.btn:hover,button:enabled:hover{filter:brightness(.95)}}
button:active{transform:scale(.985)}
.note{margin:16px 0 10px}
details{border-bottom:1px solid var(--line)}
summary{min-height:46px;padding:10px 0;font-size:15px;font-weight:550;list-style:none;display:flex;justify-content:space-between;align-items:center;gap:12px}
summary::-webkit-details-marker{display:none}
summary:after{content:"+";font-size:21px;line-height:1;color:var(--quiet)}
details[open] summary:after{content:"−"}
details p{max-width:75ch;margin:9px 0}
footer{gap:8px 22px;flex-wrap:wrap;padding:20px 0 28px;font-size:13px}
footer a:last-child{margin-inline-start:auto}
dialog{container-type:inline-size;overflow-wrap:anywhere;border:1px solid var(--line);border-radius:24px;width:min(440px,94%);padding:24px;background:var(--paper);color:var(--ink)}
dialog::backdrop{background:#10171e66}
dialog h2{font-size:22px;letter-spacing:-.7px}
.close{flex:none;width:44px;min-height:44px;padding:0;font-size:24px;background:var(--soft);font-weight:400}
dialog p{margin:12px 0}
dialog .cap{color:var(--gem);font-weight:580;margin:10px 0}
dialog .tag{margin:8px 0 16px}
dialog .price{margin-top:10px}dialog .btn{width:100%}dialog p a{text-decoration:underline}
dialog .compare{border-block:1px solid var(--line);padding:9px 0 12px;font-size:14px;display:grid;grid-template-columns:1fr auto;align-items:center;gap:6px}
@container (max-width:17em){
 dialog .compare{grid-template-columns:minmax(0,1fr)}
 dialog select{max-width:100%}
}
select{border:1px solid var(--line);border-radius:12px;padding:6px;font:inherit;min-height:44px;height:max(44px,2em);color:inherit;background:var(--paper)}
output{grid-column:1/-1;font-size:14px;color:var(--quiet)}
.panel .secondary{background:var(--soft);color:var(--ink)}
#account{margin:20px auto}
.panel{border-radius:22px;border:1px solid var(--line);padding:24px;margin:20px 0}
.panel h2{font-size:19px}
.panel p{margin:8px 0 18px}
.panel .btn{width:fit-content;padding-inline:22px}
#account a:not(.btn){text-decoration:underline}
@media(prefers-color-scheme:dark){:root{--ink:#f6f7f8;--paper:#1a1b1d;--soft:#2c2e32;--quiet:#bdbfc6;--line:#393c42;--gem:#77debe}}
@media(max-width:900px),(max-height:760px){
header{min-height:60px;padding-block:4px}h1{margin-top:16px}.wrap{width:min(1140px,94%)}section{gap:10px}article{padding:14px 16px;gap:6px}b{font-size:31px}.cap{margin-bottom:4px}
}
@media(max-width:740px){
h1{font-size:clamp(20px,5.65vw,25px)}
.wrap{width:calc(100% - 28px)}header:has(nav){display:flex;padding-block:6px 8px;gap:4px 12px}
.brand{font-size:18px}nav{order:1;width:100%}nav a{flex:1;padding:8px 6px}
.title{margin:4px 0 12px;gap:8px}.title .tag{margin-top:8px;padding:4px 10px;font-size:12px}
.sub{font-size:13px}.orbit{width:20px;height:20px}section{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
article{padding:16px;gap:8px;border-radius:17px}article h2{font-size:17px;gap:6px}
article .cap,article small{font-size:13px}article b{font-size:27px;letter-spacing:-1px}
article button{font-size:13px;min-height:44px;padding:7px}
footer a:last-child{margin:0}footer{gap:12px 17px}
#account{margin-top:20px}.panel,dialog{padding:18px}
}
@media(min-width:741px) and (max-height:860px){
 header{min-height:60px;padding-block:4px}h1{margin:12px 0 0;font-size:28px}.sub{margin:0}
 .title{margin:0 0 8px}section{gap:12px}
 article{padding:14px 17px;gap:6px}article b{font-size:30px}
}
@media(min-width:741px) and (max-width:960px){
 article{padding:13px}article h2{font-size:17px;gap:5px}article b{font-size:26px}
 .planTitle .cap{font-size:12px}.planTitle small{font-size:11px}.orbit{width:21px;height:21px}
}
@media(max-width:560px){section{grid-template-columns:1fr;gap:12px}article{padding:18px}article h2{font-size:19px}article b{font-size:30px}}
@media(max-width:390px){article{padding:14px}article small{font-size:12px}.wrap{width:calc(100% - 22px)}}
@media(max-width:349px){.title{flex-wrap:wrap}.catalogTools select{min-width:100%}}

:root,:root[data-theme=light]{color-scheme:light;--paper:#f8faff;--ink:#0a112b;--quiet:#465370;--line:#c8d2e7;--panel:#fff;--accent:#354bae;--soft:#edf1fc;--gem:var(--accent)}
:root[data-theme=dark]{color-scheme:dark;--paper:#040615;--ink:#fafaff;--quiet:#b8c0d9;--line:#282d48;--panel:#0d1126;--accent:#9bb9ff;--soft:#1a203a}
@media(prefers-color-scheme:dark){:root:not([data-theme]){color-scheme:dark;--paper:#040615;--ink:#fafaff;--quiet:#b8c0d9;--line:#282d48;--panel:#0d1126;--accent:#9bb9ff;--soft:#1a203a}}
article,.panel,dialog,nav a[aria-current]{background:var(--panel)}
article .choice.primary,.btn{background:var(--accent);color:var(--panel)}
article .choice.secondary:not(.muted),.btn.secondary{background:var(--panel);border:1px solid var(--accent);color:var(--accent)}
article button,.panel .btn{min-height:44px}
.catalogTools{display:flex;flex-wrap:wrap;max-width:100%;align-items:center;justify-content:space-between;gap:16px;flex-shrink:0}
.catalogTools a{color:var(--accent);font-weight:560;font-size:14px;display:flex;align-items:center;min-height:44px}
@media(max-width:740px){
 .title{display:block}
 .catalogTools{margin-top:6px;gap:6px}
 .catalogTools a{font-size:13px}
}
@media(max-width:349px){.catalogTools{flex-wrap:wrap}}

.panel .btn+.btn,.panel .btn+p+.btn,dialog .btn+.btn{margin-top:10px}
dialog .btn{width:100%;margin-top:12px}
dialog .return-app{background:var(--soft);color:var(--ink)}
dialog{max-height:90dvh;overflow:auto}
a:focus-visible,button:focus-visible{outline-color:var(--accent)}
[hidden]{display:none!important}
`;
