import {creditPolicy} from './credit-policy.mjs';
export function creditNote(vi=true){
 const n=creditPolicy.months;
 return vi?
 'Chưa mở bán. Mỗi lần mua có hạn '+n+' tháng riêng và không tự gia hạn. Khi bạn bật dùng credit, StartupBot dùng hết hạn mức tuần trước, sau đó trừ credit sắp hết hạn trước. Mua thêm không đổi gói, ngày gia hạn hoặc hạn của credit cũ.':
 'Not yet available. Each purchase lasts '+n+' months and does not auto-renew. If you enable extra credits, your weekly allowance is used first, then the credits that expire soonest. A purchase does not change your plan, renewal date or earlier expiry dates.';
}
export function creditReturn(req){
 const vi=(req.headers.get('accept-language')||'vi').startsWith('vi');
 const t=(a,b)=>vi?a:b;
 const html=`<!doctype html><html lang="${t('vi','en')}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
 <title>StartupBot · ${t('Mua thêm lượt dùng AI','Extra AI usage')}</title>
 <style>body{font:16px/1.55 system-ui,sans-serif;margin:auto;background:#f6f6f6;color:#191919}main{margin:8vh auto;padding:24px;max-width:490px;width:calc(100% - 76px);background:#fff;border-radius:18px;border:1px solid #ddd}p{color:#474747}h1{font-size:26px;line-height:1.2}a{color:inherit;text-underline-offset:4px}</style></head>
 <body><main><b>StartupBot · Dodo Test</b><h1>${t('Mua thêm lượt dùng AI','Extra AI usage')}</h1>
 <p>${t('Bạn đã rời cổng thanh toán thử. Không có tiền thật được chuyển. Hệ thống đối chiếu kết quả trực tiếp với Dodo. Không cần thanh toán lại.','You left the test checkout. No real money was charged. StartupBot checks the result directly with Dodo. No further payment is needed.')}</p>
 <p>${creditNote(vi)}</p><a href="/billing?lang=${t('vi','en')}">${t('Xem các gói','View plans')}</a></main></body></html>`;
 return new Response(req.method==='HEAD'?null:html,{headers:{'Cache-Control':'private, no-store','Content-Type':'text/html; charset=utf-8','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}});
}
