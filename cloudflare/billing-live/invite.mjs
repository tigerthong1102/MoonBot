import {creditNote} from './credit-view.mjs';
import {run} from './invite-client.mjs';
export function invitation(req){
  const nonce=crypto.randomUUID().replaceAll('-','');
  const headers={
    'Content-Type':'text/html; charset=utf-8','Content-Language':'vi','X-Robots-Tag':'noindex, nofollow',
    'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
    'Permissions-Policy':'camera=(), microphone=(), geolocation=()', 'Cross-Origin-Opener-Policy':'same-origin',
    'Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  };
  const html=`<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Thanh toán riêng · StartupBot Plus</title><link rel="icon" href="/startupbot-icon-192.png">
  <style nonce="${nonce}">
  *{box-sizing:border-box}body{margin:0;background:#fafafa;color:#171717;font:15px/1.53 system-ui,sans-serif}
  [hidden]{display:none!important}a{color:inherit;text-underline-offset:3px}header,.line,.pair,footer{display:flex;align-items:center;justify-content:space-between;gap:12px}
  header,main,footer{width:min(94%,900px);margin:auto}header{padding:26px 6px 20px}.brand{display:flex;align-items:center;gap:9px;font-size:19px;font-weight:650;text-decoration:none}
  .two{display:grid;grid-template-columns:.94fr 1.06fr;gap:18px;align-items:start}section,aside,details{background:white;border:1px solid #dedede;border-radius:21px;padding:26px;min-width:0}
  aside{background:#f4f5f6;border-color:#eee}h1,h2,p{margin:0}h1{font-size:27px;line-height:1.25;letter-spacing:-.65px;margin:16px 0 8px}h2{font-size:21px;line-height:1.32;margin-bottom:8px}
  .tag{display:inline-flex;border:1px solid #c2dfd1;border-radius:18px;color:#185640;font-size:13px;font-weight:600;background:#e4f4ec;padding:4px 11px}
  .total{display:flex;align-items:baseline;gap:8px;margin-bottom:12px}.total strong{font-size:42px;letter-spacing:-1.7px;line-height:1.2}.total span{font-weight:600}
  p,footer,.hint{color:#535353}.hint,footer{font-size:13px}p+p{margin-top:10px}.rule{border-top:1px solid #ddd;margin:18px 0}
  input,button,select,textarea{width:100%;font:inherit;font-size:16px;color:inherit;border-radius:12px;border:1px solid #ccc;background:#fff;padding:11px 13px;min-width:0}
  label{display:block;font-weight:550;font-size:14px;margin:16px 0 6px}button{border-radius:26px;min-height:46px;font-size:15px;font-weight:600;cursor:pointer;margin-top:15px;background:#171717;color:white;border-color:#171717}
  button:hover{background:#353535}button.sub{color:#202020;background:#fff;border-color:#d6d6d6}button.sub:hover{background:#f5f5f5}button:disabled{opacity:.55;cursor:default}
  :focus-visible{outline:3px solid #4186dc;outline-offset:3px}.pair>button{flex:1}input[readonly]{background:#f6f6f6}
  .choice{display:flex;align-items:flex-start;gap:10px;font-weight:400}.choice input{flex:none;width:18px;height:18px;accent-color:#171717}
  #msg:not(:empty),#reply:not(:empty){padding:12px;background:#f2f4f7;border-radius:10px;margin-top:15px;font-size:14px;white-space:pre-wrap}
  #msg.error{color:#942717;background:#fff1ec}#identity,#msg,#reply{overflow-wrap:anywhere}details{padding:16px 22px;margin-top:18px;border-radius:16px}summary{font-weight:600;cursor:pointer}details p{margin-top:10px}
  footer{justify-content:flex-start;flex-wrap:wrap;padding:18px 6px;gap:18px}progress{width:100%;accent-color:#17644a}textarea{resize:vertical}#remaining{margin-top:14px}
  @media(max-width:720px){header,main,footer{width:calc(100% - 28px)}header{padding:15px 2px}.two{grid-template-columns:1fr;gap:12px}section,aside{padding:19px}h1{font-size:23px;margin:12px 0 4px}.total strong{font-size:33px}.rule{margin:10px 0}p{font-size:14px}details{margin-top:12px;padding:15px}footer{gap:12px}}
  </style></head><body>
  <header><a href="/vi/" class="brand"><img src="/startupbot-icon-192.png" width="32" height="32" alt="">StartupBot</a><a href="/billing?lang=vi">Xem các gói</a></header>
  <main><div class="two">
  <aside><span class="tag">Dành riêng cho tài khoản được mời</span>
  <h1>StartupBot Plus</h1><div class="total"><strong>0,50</strong><span>USD · một lần</span></div>
  <p>Dùng Plus 30 ngày với hạn mức thu nhỏ. Hạn mức đặt lại mỗi 7 ngày, đợt cuối tính theo số ngày còn lại.</p>
  <div class="rule"></div>
  <p><b>Đây là thanh toán thật.</b> Chỉ xác nhận khi tổng tiền trên Dodo là 0,50 USD, kể cả thuế.</p>
  <p class="hint">Thanh toán một lần, không tự gia hạn. Khi Plus được kích hoạt, bạn sẽ tự động quay về ứng dụng StartupBot.</p>
  </aside>
  <section>
  <div id="loading" role="status">Đang kiểm tra tài khoản…</div>
  <noscript>Hãy bật JavaScript để xác minh tài khoản.</noscript>
  <form id="auth" hidden method="post">
  <h2 id="title">Xác minh email</h2><p id="hint">Dùng địa chỉ email được mời để tạo tài khoản StartupBot.</p>
  <label for="mail">Email</label><input required type="email" id="mail" autocomplete="username" maxlength="254" placeholder="ban@congty.vn">
  <div id="codes" hidden><label for="code" id="codeLabel">Mã xác minh</label><input id="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="8"></div>
  <div id="passwords" hidden><label for="pass" id="passLabel">Mật khẩu</label><input id="pass" type="password" maxlength="128" autocomplete="new-password"></div>
  <button type="submit" id="submit">Gửi mã xác minh</button>
  <button class="sub" id="change" type="button">Đã có tài khoản? Đăng nhập</button>
  </form>
  <div id="account" hidden>
  <h2 id="headline"></h2><p id="identity"></p><div class="rule"></div>
  <p id="status" aria-live="polite"></p>
  <form id="order" method="post" hidden>
  <label class="choice"><input type="checkbox" required id="agree"><span>Tôi đồng ý với <a href="/vi/terms/#managed-ai" target="_blank" rel="noopener">điều khoản AI</a> và xác nhận mua lượt Plus 30 ngày, không tự gia hạn.</span></label>
  <button id="buy" type="submit">Tiếp tục đến Dodo · 0,50 USD</button></form>
  <form id="ai" hidden method="post"><a href="https://app.startupbot.ai/#plan-updated" rel="noreferrer">Mở StartupBot Plus</a>
  <p id="remaining"></p><progress value="0" max="100" aria-label="Hạn mức còn lại"></progress>
  <p class="hint" id="reset"></p>
  <label for="model">Mô hình AI</label><select id="model"></select>
  <label for="prompt">Thử soạn thảo</label><textarea id="prompt" placeholder="Viết lời chào cho khách hàng mới" rows="3" required maxlength="1000"></textarea>
  <button id="send" type="submit">Gửi yêu cầu AI</button><div id="reply" aria-live="polite"></div></form>
  <div class="pair"><button class="sub" id="refresh">Cập nhật</button><button class="sub" id="logout">Đăng xuất</button></div>
  </div>
  <div id="msg" role="status" aria-live="polite"></div>
  </section></div>
  <details><summary>Mua thêm lượt dùng AI (credit)</summary><p>${creditNote()}</p></details>
  </main>
  <footer><a href="/vi/terms/">Điều khoản</a><a href="/vi/privacy/">Quyền riêng tư</a><a href="/vi/refunds/">Chính sách hủy</a><a href="mailto:support@startupbot.ai">Hỗ trợ</a></footer>
  <script nonce="${nonce}">(${run.toString()})();</script></body></html>`;
  return new Response(req.method==='HEAD'?null:html,{headers});
}
