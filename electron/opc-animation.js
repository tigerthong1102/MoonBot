export const duration=24;
const palettes={
  indigo:["#070b27","#303883","#ed9986","#17375d"],
  jade:["#021725","#086572","#f6bc82","#085263"],
  plum:["#1b0b34","#784785","#fc9d86","#3b275c"],
};
const clamp=x=>Math.max(0,Math.min(1,x));
const ease=x=>clamp(x)**2*(3-2*clamp(x));
const random=i=>Math.abs(Math.sin(i*396.23+91)*4831)%1;
const {sin,cos,PI}=Math;
const constellation=[[145,432],[261,360],[308,224],[416,336],[577,369],[474,468],[486,589],[355,528],[226,606],[250,481],[145,432]];

export function sunrise(caption,time) {
  if (time<=19) return 0;
  const text=caption.normalize("NFC").toLowerCase();
  const morning=/(?:ban ngày|bình minh|hừng đông|mặt trời mọc|trời sáng|\b(?:daylight|dawn|sunrise|sun rises|day breaks)\b)/u;
  if (!morning.test(text) || /(?:chưa|không|chẳng|\b(?:never|no|without|not|cannot|neither|nor)\b|n['’]t\b)/u.test(text)) return 0;
  return ease((time-19)/3.6);
}

export function drawFilm(canvas,film,time) {
  const ctx=canvas.getContext("2d"),t=Math.max(0,Math.min(duration,time));
  const [sky,mist,dusk,water]=palettes[film.palette];
  const storm=ease((t-7)/4)*(1-ease((t-13)/4)),dawn=ease((t-15)/5);
  const morning=sunrise(film.captions[3],t);
  const stars=film.ending==="constellation";
  ctx.save();
  ctx.scale(canvas.width/720,canvas.height/1280);
  const rect=(x,y,w,h,color)=>{ctx.fillStyle=color;ctx.fillRect(x,y,w,h);};
  const dot=(x,y,r,color,ry=r,angle=0)=>{
    ctx.beginPath();ctx.ellipse(x,y,r,ry,angle,0,PI*2);ctx.fillStyle=color;ctx.fill();
  };
  const polygon=(points,color)=>{
    ctx.beginPath();for(const [x,y] of points)ctx.lineTo(x,y);
    ctx.closePath();ctx.fillStyle=color;ctx.fill();
  };
  const glow=(x,y,r,color)=>{
    const g=ctx.createRadialGradient(x,y,0,x,y,r);
    g.addColorStop(0,color);g.addColorStop(1,color.slice(0,7)+"00");
    rect(x-r,y-r,r*2,r*2,g);
  };
  const shade=(top,bottom,colors)=>{
    const g=ctx.createLinearGradient(0,top,0,bottom);
    colors.forEach((color,i)=>g.addColorStop(i/(colors.length-1),color));
    rect(0,top,720,bottom-top,g);
  };
  const sparkle=(x,y,r)=>{
    glow(x,y,8*r,"#ffbd58a8");
    polygon([[x-r,y],[x-0.15*r,y-r*0.22],[x,y-r*1.65],[x+r*0.15,y-r*0.22],[x+r,y],[x+0.15*r,y+0.22*r],[x,y+r*1.65],[x-0.15*r,y+0.22*r]],"#fffad7");
  };
  shade(0,850,[sky,mist,dusk]);
  if (morning) {
    ctx.globalAlpha=morning;
    shade(0,850,["#254a87","#8b92ca","#ffac88","#fff1ab"]);
    const y=835-210*morning;
    glow(355,y,340,"#ffba52bf");
    glow(355,y,163,"#fff3a5dc");
    dot(355,y,53,"#fffddb");
  }
  ctx.globalAlpha=(1-storm*0.9)*(1-morning);
  for(let i=1;i<=260;i++){
    const x=(random(i)*770+0.8*t)%770,y=720*random(2*i+21);
    const size=0.3+random(i*5)*1.6*(1+sin(2*t+i)*0.5);
    if (i%28===0) sparkle(x,y,size*2);
    else dot(x,y,size,"#fff6ddac");
  }
  const moon=510-15*t;
  glow(moon,290,225,"#ffedb444");
  dot(moon,290,61,"#fff4d6");
  dot(moon+23,272,58,sky);
  ctx.globalAlpha=(0.28+storm*0.7)*(1-0.68*morning);
  for (let layer=0;layer<5;layer++){
    for(let i=0;i<20;i++){
      const x=(random(i+61*layer)*1300+1900-t*(6+layer*7))%1300-290;
      const y=360+layer*99+65*sin(x/190+layer)+random(i+19)*24;
      dot(x,y,80+random(i)*170,layer%2?sky:mist,16+40*random(i+39)+storm*56,-0.085);
    }
  }
  ctx.globalAlpha=0.8*storm;
  rect(0,0,720,850,"#040f26");
  ctx.globalAlpha=1;
  for(let i=0;i<3;i++){
    const path=[[0,850]];
    for(let x=0;x<=720;x+=6)path.push([x,747+i*34+sin(x/99+i*15)*36+sin(x/42+i)*14+sin(x/13)*4]);
    polygon([...path,[720,850]],["#242849aa","#1a2647","#0c1733"][i]);
  }
  shade(836,1280,[water,"#070f21","#02091c"]);
  if (morning) {
    ctx.globalAlpha=morning;
    shade(836,1280,["#faad7a","#455483","#070f21","#02091c"]);
    ctx.globalAlpha=1;
  }
  const cx=530-4*t,cy=617;
  if (!stars) {
    polygon([[cx-116,844],[cx-76,799],[cx+41,785],[cx+120,844]],"#091225");
    polygon([[cx-38,800],[cx-19,640],[cx+19,640],[cx+39,800]],"#ede4cc");
    polygon([[cx,640],[cx+19,640],[cx+39,800],[cx+4,798]],"#475275");
    for (const y of [658,722]) rect(cx-(y===658?22:29),y,y===658?44:58,18,"#b75046");
    rect(cx-28,594,56,50,"#0d1129");
    polygon([[cx-42,594],[cx,553],[cx+42,594]],"#cc6046");
    rect(cx-22,600,44,33,dawn>0.1?"#fff8c6":"#364160");
    ctx.globalAlpha=dawn;
    const h=200*sin(2*t);
    polygon([[cx,cy],[0,cy-115+h],[0,cy+110+h]],"#ffe5a548");
    glow(cx,cy,255,"#ffb74bda");sparkle(cx,cy,30);
    ctx.globalAlpha=1;
  }
  const reflect=stars?355:cx+(355-cx)*morning;
  for(let i=0;i<490;i++){
    const z=random(i+227)**1.7,x=720*random(i)+12*sin(t*1.4+i),y=837+z*454+sin(t*3+i)*z*9;
    const bright=Math.abs(x-reflect)<(25+z*168)*random(i+7);
    ctx.globalAlpha=(0.1+0.35*random(i+29))*(bright?0.5+dawn:0.5);
    dot(x,y,4+z*38,bright?"#ffd66e":"#98d7ee",0.7+z*1.5,0.05*cos(i+t));
  }
  ctx.globalAlpha=1;
  if (storm) {
    ctx.globalAlpha=storm*0.48;
    for(let i=0;i<270;i++){
      const y=(random(i+19)*1430+t*(820+130*random(i)))%1430;
      dot((random(i)*1050+1200-0.3*y)%1050-110,y,0.8,"#d2f7ff",13+random(i)*18,0.29);
    }
    ctx.globalAlpha=1;
  }
  if(stars && dawn) {
    ctx.globalAlpha=1-0.47*morning;
    const progress=ease((t-15)/6)*10;
    for(let i=0;i<progress;i++){
      const [x,y]=constellation[i],[u,v]=constellation[i+1];
      ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+(u-x)*clamp(progress-i),y+(v-y)*clamp(progress-i));
      ctx.strokeStyle="#ffe9a1bc";ctx.lineWidth=2.5;ctx.stroke();
      sparkle(x,y,7+sin(i+t*3)*2);
    }
  }
  const fly=s=>{
    const finish=ease((s-13)/3);
    return [(1-finish)*(115+21*s+78*sin(s*0.79)) + finish*(stars?145:cx),
      (1-finish)*(545+87*sin(s*1.5)+215*ease((s-8)/4))+finish*(stars?432:cy)];
  };
  const [x,y]=fly(t),light=1-0.91*storm;
  ctx.globalAlpha=1-ease((t-16)/2);
  for(let i=1;i<95;i++){
    const [a,b]=fly(t-i*0.019);
    dot(a+random(i)*14-7,b+(random(i+4)-0.5)*i*0.68,light*(1-i/97)*3.5,"#ffe992aa");
  }
  glow(x,y,144*light,"#ffc439cd");
  ctx.save();ctx.translate(x,y);ctx.rotate(0.28*cos(1.5*t)-0.24+0.21*sin(t*4)*storm);
  const scale=1.15+0.35*sin(t*0.72);
  ctx.scale(scale,scale);
  if(film.hero==="paperPlane"){
    polygon([[-52,-34],[62,-10],[-13,6]],"#fff7de");
    polygon([[-13,6],[62,-10],[-4,31]],"#cb885a");
    polygon([[-29,14],[62,-10],[-4,31]],"#ffe2a1");
  }else{
    dot(-12,-17,27,"#ffeecab8",6+5*sin(t*22),0.7+0.5*sin(t*22));
    dot(0,-20,24,"#fff8e4c9",7,-1.6+0.8*sin(t*22));
    dot(0,0,23,"#182031",15);
    dot(-13,2,15,storm>0.89?"#d39d4d":"#fff394",13);
    dot(16,-4,13,"#101528");dot(21,-6,3,"#fff");
  }
  ctx.restore();
  ctx.globalAlpha=1;
  const index=t<3.5?0:t<9?1:t<15?2:3;
  const alpha=ease((t-[0,3.5,9,15][index])/0.6)*ease(([3.5,9,15,24][index]-t)/0.58);
  ctx.globalAlpha=alpha;
  ctx.textAlign="center";ctx.fillStyle="#fff4d5";
  ctx.font=index?"500 38px system-ui":"bold 57px Georgia,serif";
  const lines=[""];
  for(const word of film.captions[index].split(/\s+/)){
    const line=(lines.at(-1)+" "+word).trim();
    if(lines.at(-1) && ctx.measureText(line).width>610) lines.push(word);
    else lines[lines.length-1]=line;
  }
  lines.forEach((line,i)=>ctx.fillText(line,360,1040+(i-(lines.length-1)/2)*(index?55:69),624));
  sparkle(360,910,8);
  ctx.globalAlpha=1-ease(t/0.55)*ease((duration-t)/1.15);
  rect(0,0,720,1280,"#030819");
  ctx.restore();
}

export function filmPlayer(film,label) {
  const root=document.createElement("div"),canvas=document.createElement("canvas"),play=document.createElement("button");
  canvas.width=720;
  canvas.height=1280;
  canvas.setAttribute("aria-label",film.captions[0]);
  drawFilm(canvas,film,1.8);
  play.type="button";
  play.className="ui-button";
  play.textContent=label+" · "+duration+"s";
  root.append(canvas,play);
  let frame;
  play.onclick=()=>{
    cancelAnimationFrame(frame);
    const start=performance.now();
    const step=now=>{
      if (!canvas.isConnected || !canvas.closest("details")?.open || canvas.closest("[hidden]")) return;
      const time=(now-start)/1000;
      drawFilm(canvas,film,time>=duration?1.8:time);
      if (time<duration) frame=requestAnimationFrame(step);
    };
    frame=requestAnimationFrame(step);
  };
  return root;
}
