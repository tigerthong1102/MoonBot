import {shopText as tr} from "./zalo-language.js";
export const termsVersion="zalo-vn-2026-12-26.1";
export const termsTitle="Điều khoản kết nối và quyền riêng tư";
export const officialHint="Khuyến nghị dùng API chính thức của Zalo do bạn sở hữu hoặc được ủy quyền.";
export const terms=[
  "Bạn tự chọn kết nối và xác nhận có quyền quản lý bot này. Không nhập mã của người khác. Không dùng để gửi thư rác, mạo danh hay thu thập dữ liệu trái phép.",
  "StartupBot dùng mã bot để xác minh danh tính và kiểm tra kết nối. Sau khi bạn đồng ý, StartupBot lưu mã đã mã hóa, nhận sự kiện tin nhắn riêng mới của bot, tự trả lời, quản lý đơn và ghi sổ. Không lấy lịch sử Zalo cá nhân hoặc danh bạ.",
  "Bạn chịu trách nhiệm về quyền sử dụng dữ liệu, việc thông báo và lấy sự đồng ý cần thiết, bảng giá, người nhận, tài khoản thanh toán, thuế và phí của gói Zalo. Chỉ ghép người cần nhận dữ liệu để thực hiện đơn.",
  "Cửa hàng và StartupBot xử lý mã hội thoại, nội dung và thông tin giao nhận để phục vụ đơn. Tin nhắn và dữ liệu liên hệ được dọn sau 7 ngày. Sổ hàng và tiền được lưu lâu dài, kể cả khi ngắt kết nối. Bản xuất của bạn và dữ liệu tại Zalo có thể được lưu riêng.",
  "Trong Sổ ca, bạn có thể tạm dừng hoặc ngắt kết nối. Ngắt sẽ dừng nhận tin và xóa liên kết khi hoàn tất. Có thể thu hồi mã tại Zalo. Tin đã gửi hoặc đang chuyển và tệp đã chia sẻ có thể không thu hồi được.",
  "StartupBot là dịch vụ độc lập. Trong phạm vi pháp luật cho phép, StartupBot không chịu trách nhiệm cho thiệt hại do bạn sử dụng trái quyền, nhập sai dữ liệu hoặc thay đổi dịch vụ ngoài kiểm soát của StartupBot. Điều này không loại trừ nghĩa vụ bảo vệ dữ liệu hay trách nhiệm bắt buộc của StartupBot."
];
export const english=[
  "Connect only a bot you are authorized to manage. Never use another person's token or use this service for spam, impersonation or unauthorized collection.",
  "StartupBot uses the token to verify the bot and its connection. After approval it stores the token encrypted, receives new private bot events, replies, processes orders and keeps business records. It does not import personal Zalo history or contacts.",
  "You are responsible for rights to the data, notices and consent, prices, recipients, payment accounts, taxes and Zalo plan charges. Only pair people who need order data.",
  "The shop and StartupBot use conversation identifiers, messages and delivery information to fulfill orders. Messages and contact details expire after seven days. Business and payment records remain after disconnection. Exported copies and data held by Zalo may be retained separately.",
  "Pause or disconnect from Shift. Disconnecting stops intake and removes the connection when complete. You may revoke the token at Zalo. Messages already sent or in flight and files already shared may be irreversible.",
  "StartupBot is independent. To the extent permitted by law, StartupBot disclaims losses from unauthorized use, incorrect entries or external service changes outside its control. Mandatory liability and data protection obligations still apply."
];
export function termsPanel(parent,authorization){
  const box=document.createElement("details");
  const title=document.createElement("summary");title.textContent=tr(termsTitle,"Connection terms and privacy");box.append(title);
  const paragraph=text=>{const p=document.createElement("p");p.textContent=text;box.append(p);};
  if(authorization)paragraph(tr("Đã cấp quyền · ","Approved · ")+new Date(authorization.at).toLocaleString(tr("vi-VN","en-US"),{timeZone:"Asia/Ho_Chi_Minh"})+" · "+authorization.version);
  for(const text of tr(terms,english))paragraph(text);
  const link=document.createElement("a");
  link.href="https://bot.zapps.me/docs/terms/";link.target="_blank";link.rel="noopener noreferrer";
  link.textContent=tr("Điều khoản Zalo Bot Platform","Zalo Bot Platform terms");box.append(link);
  parent.append(box);
  if(authorization?.mode==="sales"){
    const help=document.createElement("details");
    const label=document.createElement("summary");
    label.textContent=tr("Gợi ý cho khách quen","Returning customers");
    const copy=document.createElement("p");
    copy.textContent=tr(
      "Trong 7 ngày, Ken có thể gợi ý từ đơn đã giao. Khách nhắn “Như cũ” để xem giá mới và chốt lại. Chỉ khi khách nhắn “Nhớ món 90 ngày”, Ken mới lưu riêng mặt hàng và số lượng trong 90 ngày. Nhắn “Quên món” để xóa gợi ý.",
      "For seven days, Ken can suggest previous purchases. Customers can send “The usual” for a new quote to confirm. Only “Remember my orders for 90 days” saves items and quantities for 90 days. Send “Forget my orders” to erase suggestions.");
    help.append(label,copy);
    parent.append(help);
  }
}
