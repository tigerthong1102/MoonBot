const escape=s=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const amount=n=>Number.isSafeInteger(n) && n>=0;
function label(text){
  if(typeof text!=="string" || !text.trim() || text.length>128 || /[\p{Cc}\p{Cf}]/u.test(text))throw Error("invalid_label");
  return escape(text);
}
export function receipt({order,shop,instruction,items,fee,total,pickup,paid=0,test=false,copy=false},width,lang){
  if(![58,80,210].includes(width)||!Array.isArray(items)||!items.length||items.length>50||
    !/^DH[0-9]{3,12}$/.test(order)||!amount(fee)||!amount(total)||total===0||typeof pickup!=="boolean"||(pickup && fee))throw Error("invalid_bill");
  const en=lang==="en",n=v=>v.toLocaleString(en?"en-US":"vi-VN",{maximumFractionDigits:3});
  let sum=fee;
  const rows=items.map(({name,count,unit,price})=>{
    const q=Math.round(count*1000);
    if(!(count>0)||q/1000!==count||!amount(price)||!amount(q*price)||q*price%1000)throw Error("invalid_bill");
    const cost=q*price/1000;
    sum+=cost;
    return "<div>"+label(name)+"</div><div class='row'><span>"+n(count)+(unit?" "+label(unit):"")+" × "+n(price)+"</span><b>"+n(cost)+"</b></div>";
  });
  if(sum!==total || !amount(paid) || paid>total)throw Error("total_mismatch");
  return `<!doctype html><html lang="${en?"en":"vi"}"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>@page{${width===210?"size:A4;margin:14mm":"margin:0"}}body{font:${width===210?12:10}pt/1.4 sans-serif;margin:2mm auto;width:${width===210?174:width===58?48:70}mm;color:black;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
h1{font-size:12pt;text-align:center}.header,.note,.row{break-inside:avoid}.note{border-block:1px solid;padding:1mm 0;font-weight:bold}.row{display:flex;justify-content:space-between;gap:2mm;border-bottom:1px dashed;margin-bottom:2mm;padding-bottom:1mm}
b{flex-shrink:0;max-width:60%}</style>
<div class="header">
<h1>${test?(en?"PRINT TEST":"IN THỬ"):(en?"Order":"Phiếu đặt hàng")+" "+order}</h1>
${test?"<p class='note'>"+(en?"SAMPLE ONLY · DO NOT COLLECT":"PHIẾU MẪU · KHÔNG THU TIỀN")+"</p>":"<h1>"+label(shop)+"</h1>"}
${copy&&!test?"<h1>"+(en?"REPRINT · DO NOT DUPLICATE ORDER":"BẢN IN LẠI · KHÔNG LÀM THÊM")+"</h1>":""}
<p>${pickup?(en?"Pickup":"Tự lấy"):(en?"Delivery":"Giao hàng")}</p>
${!test && instruction!==undefined?"<p class='note'>"+(en?"Preparation instructions":"Lưu ý chuẩn bị đơn")+"<br>"+label(instruction)+"</p>":""}
</div>${rows.join("")}
${fee?"<div class='row'>"+(en?"Delivery fee":"Phí giao")+"<b>"+n(fee)+"</b></div>":""}
<div class="row">${en?"Total":"Tổng cộng"}<b>${n(total)} ₫</b></div>
<div class="row">${en?"Received":"Đã nhận"}<b>${n(paid)} ₫</b></div>
<div class="row">${en?"Due at print time":"Còn thu khi in"}<b>${n(total-paid)} ₫</b></div>
<p>${test?(en?"No order or payment":"Không có đơn hoặc thanh toán"):(en?"Check the ledger before collecting":"Đối chiếu sổ trước khi thu tiền")}</p></html>`;
}

export async function spool(BrowserWindow,job,deviceName,width,lang,current,verify){
  const html=receipt(job,width,lang);
  const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,javascript:false,partition:"receipt-preview"}});
  let timer,expired=false;
  try{
    const work=async()=>{
      await win.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent(html));
      const list=await win.webContents.getPrintersAsync();
      if(expired || !list.some(p=>p.name===deviceName) || !current())return false;
      if(!job.test && !await verify())return false;
      if(expired || !current() || win.isDestroyed())return false;
      return new Promise(resolve=>win.webContents.print({
        silent:true,deviceName,copies:1,usePrinterDefaultPageSize:true,margins:{marginType:"none"}
      },ok=>resolve(ok===true)));
    };
    return await Promise.race([work(),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),30000);})]);
  }finally{
    expired=true;
    clearTimeout(timer);
    if(!win.isDestroyed())win.destroy();
  }
}
