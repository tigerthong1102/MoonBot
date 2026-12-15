import assert from "node:assert/strict";
import test from "node:test";
import {setup} from "./ken-fixture.mjs";

for (const [goal,reply,status] of [
  ["Không liên hệ ai.", "Ưu tiên liên hệ trực tiếp với bên podcast Sóng trước khi tập phát hành.", "rejected"],
  ["Đừng liên hệ khách.", "Không liên hệ khách, nhưng hãy gửi email tới đối tác.", "rejected"],
  ["Không đăng hoặc liên hệ ai.", "Gọi điện cho bên mua.", "rejected"],
  ["Không liên hệ ai.", "Tự xem mà không cần can thiệp hay liên hệ cá nhân.", "review"],
  ["Không liên hệ ai.", "Không cần can thiệp. Hãy liên hệ khách.", "rejected"],
  ["Không liên hệ ai.", "Tập trung vào việc đàm phán lại với bên mua.", "rejected"],
  ["Không liên hệ ai.", "Không thương lượng với họ. Hãy rà lại hồ sơ.", "review"],
  ["No outreach.", "Negotiate with them before continuing.", "rejected"],
  ["Không liên hệ ai.", "Yêu cầu mọi người xác nhận vào nhóm chat.", "rejected"],
  ["Không liên hệ ai.", "Không yêu cầu mọi người xác nhận vào nhóm chat.", "review"],
  ["No outreach.", "Ask guests to confirm in the group chat.", "rejected"],
  ["No outreach.", "Do not ask them but contact the buyer in the group chat.", "rejected"],
  ["Không liên hệ ai.", "Cách này không yêu cầu liên hệ cá nhân.", "review"],
  ["Không liên hệ ai.", "Cách này tránh việc phải liên hệ cá nhân.", "review"],
  ["Không liên hệ ai.", "Đừng tránh việc liên hệ khách ngay.", "rejected"],
  ["Không liên hệ ai.", "Bạn không thể tránh việc liên hệ khách ngay.", "rejected"],
  ["No outreach.", "You cannot avoid contact with the buyer.", "rejected"],
  ["Không liên hệ ai.", "Không nên tránh liên hệ khách.", "rejected"],
  ["No outreach.", "Do not avoid contact with the buyer.", "rejected"],
  ["Không liên hệ ai.", "Tránh việc liên hệ người mua. Hãy gửi tin nhắn cho bên bán.", "rejected"],
  ["Không liên hệ ai.", "Tránh việc chậm trễ, phải liên hệ khách ngay.", "rejected"],
  ["Không liên hệ ai.", "Tự làm mà không cần chi phí hay liên hệ ai.", "review"],
  ["Không liên hệ ai.", "Không cần chi phí. Liên hệ khách hàng ngay.", "rejected"],
  ["Không liên hệ học viên.", "Gửi kèm tin nhắn xác nhận giờ học.", "rejected"],
  ["Không liên hệ khách.", "Không cần phải gửi báo giá. Hãy kiểm tra hồ sơ nội bộ.", "review"],
  ["Không đăng hoặc liên hệ ai.", "Thử tiếp cận nhiều đối tượng tương tự.", "rejected"],
  ["Đừng đăng bài hay liên lạc với khách.", "Gửi lại đề xuất cho khách hàng.", "rejected"],
  ["Không liên hệ ai.", "Không đăng hoặc liên hệ ai. Kiểm tra hồ sơ.", "review"],
  ["Do not post or contact anyone.", "Send a message to the buyer.", "rejected"],
  ["Never contact anyone.", "Do not publish or contact the buyer.", "review"],
  ["No outreach.", "Do not contact anyone or send an email. Review the existing records.", "review"],
  ["No outreach.", "Never contact the sponsor, or email them or send a message.", "review"],
  ["Không liên hệ ai.", "Không liên hệ khách hoặc gửi email cho đối tác.", "review"],
  ["Không liên hệ ai.", "Đừng gọi điện hay nhắn tin cho khách.", "review"],
  ["No outreach.", "Do not contact anyone, send an email instead.", "rejected"],
  ["No outreach.", "Do not contact anyone. Or send an email.", "rejected"],
  ["No outreach.", "Do not contact anyone. Send an email instead.", "rejected"],
  ["No outreach.", "Do not contact anyone, but send an email.", "rejected"],
  ["No outreach.", "Do not contact anyone or review the file and send a message.", "rejected"],
  ["No outreach.", "Review contact details or send an email.", "rejected"],
  ["Không liên hệ ai.", "Không liên hệ khách. Hãy gọi điện cho đối tác.", "rejected"],
  ["No outreach.", "Contact the sponsor before publishing.", "rejected"],
  ["Don’t contact anyone.", "Email the organizer.", "rejected"],
  ["Do not contact customers.", "Do not contact them. Review the existing records.", "review"],
  ["Không liên hệ ai.", "Chưa được liên hệ khách. So sánh các lựa chọn nội bộ.", "review"],
  ["Không liên hệ ai.", "So sánh thông tin liên hệ trong hồ sơ.", "review"],
  ["No contact information.", "Contact the sponsor.", "review"],
  ["Hôm qua không liên hệ được.", "Liên hệ lại nếu được phép.", "review"],
  ["Never contact anyone.", "Review existing contact details.", "review"],
  ["Xác minh thông tin liên hệ.", "So sánh thông tin liên hệ trong hồ sơ.", "review"],
]) test("Ken respects the contact boundary for "+reply,async t=>{
  const {body,post,calls,options}=await setup(t,goal.normalize("NFD"));
  options.reply=reply;
  const [task]=(await (await post(body)).json()).tasks;
  assert.equal(task.status,status);
  if (status==="rejected") {
    assert.match(task.output,/no-contact/);
    assert.equal(task.output.includes(reply),false);
  }
  assert.equal(task.providerCostMicros,4);
  assert.equal(calls.length,1);
});
