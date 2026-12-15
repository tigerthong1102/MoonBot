import { describe, expect, it } from "vitest";
import { alreadyCovered, maySuggestWorkBot } from "./work-bot-intent.ts";
import { chiefOfStaffSystemPrompt } from "./chief-of-staff.ts";

describe("routing a private request to the built-in helper", () => {
  it.each([
    "Xem giúp tôi báo cáo theo dõi doanh số tuần trước", "What is the capital of France?", "Thủ đô Canada là gì?", "Ken, 82 × 27 bằng bao nhiêu?", "Say MARIGOLD",
    "QA17. Ken, answer directly in this conversation without creating a bot or using tools. What is the capital of Japan? Reply in one sentence in Vietnamese.",
    "Hãy phân tích kỹ chiến lược bán hàng này và viết báo cáo cho tôi",
    "Tóm tắt báo cáo tuần này", "Soạn một email báo giá cho khách hàng",
    "Dịch câu “Theo dõi tồn kho hằng ngày” sang tiếng Anh", "What is a stock monitor?",
    "How can I track sales every week?", "Should I monitor this?", "Viết ví dụ theo dõi doanh thu mỗi ngày",
    "Nhắc tôi họp lúc ba giờ chiều mai", "Kiểm tra kho một lần thôi", "Check my weekly report just this once",
    "Doanh thu mỗi ngày là bao nhiêu?", "Theo dõi đơn hàng như thế nào?", "How is our weekly report?",
    "Lịch theo dõi tồn kho là gì?", "Đừng theo dõi tin tức AI nữa", "Stop tracking sales every Monday",
    "Cancel my daily email report", "Không cần tạo bot, theo dõi trong chat này nhé",
    "Can you create a bot to monitor stock weekly?", "Tạo phòng ban chăm sóc khách hàng theo dõi đơn mỗi ngày",
    "Lập phòng Marketing và tuyển một chuyên viên theo dõi quảng cáo",
    "Should we set up a sales department to monitor leads?", "Tạo bot riêng giúp tôi",
    "Theo dõi trong hôm nay thôi", "Không theo dõi nữa", "Cập nhật trực tiếp kết quả này",
    "Dịch: 'Monitor my sales every week'", "Which monitor should I buy?",
    'hello\n\n<attached-file path="/private/monitor-weekly.txt" name="monitor-weekly.txt" />',
  ])("uses no classification model for %s", text => expect(maySuggestWorkBot(text)).toBe(false));

  it.each([
    "Theo dõi tin AI hằng ngày và báo mình khi có thay đổi",
    "Tôi cần theo dõi tin tuc AI hang ngay, cap nhat lien tuc cho toi nhe",
    "Từ nay phụ trách chăm sóc khách hàng", "Tổng hợp doanh thu mỗi sáng", "Kiểm tra tồn kho hàng tuần giúp tôi",
    "Bao cho toi moi khi gia vang thay doi", "Can you monitor inventory for me?",
    "Please alert me when the price changes", "Follow the synthetic inventory on Mondays",
    "Tóm tắt tin tức mỗi sáng", "Review returns daily", "Track inventory weekly", "Send me a sales report each Friday",
    "毎朝、市内の通行止めを調べて変化を知らせてください。", "أخبرني يوميًا بأي تغييرات في أسعار الورق.",
    "Track the stock every week FAILURE_STOP", "Monitor BUS_STOP weekly",
    "每日审核库存", "Stokları takip et",
  ])("allows semantic review, never automatic creation, for %s", text => expect(maySuggestWorkBot(text)).toBe(true));

  it("suppresses equivalent topics while retaining separate responsibilities", () => {
    expect(alreadyCovered("Theo dõi tồn kho hàng tuần", ["Tồn kho"])).toBe(true);
    expect(alreadyCovered("Monitor inventory daily", ["Track inventory weekly"])).toBe(true);
    expect(alreadyCovered("Theo dõi hóa đơn phải thu", ["Hóa đơn phải trả"])).toBe(false);
    expect(alreadyCovered("Tồn kho chi nhánh Huế", ["Tồn kho chi nhánh Hà Nội"])).toBe(false);
  });

  it("separates a missing role from a team proposal without promising automatic creation", () => {
    const prompt = chiefOfStaffSystemPrompt("ken", [{ id: "ken", name: "Ken", chiefOfStaff: true, defaultBot: {} }], true);
    expect(prompt).toContain("Prefer existing teammates");
    expect(prompt).toContain("propose_team_setup once");
    expect(prompt).toContain("Creating bots or departments requires review");
    expect(prompt).not.toContain("add one with create_bot without asking first");
    expect(prompt).not.toContain("applies immediately at every access level");
  });
});
