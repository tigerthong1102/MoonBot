import { activeLocale } from "@/lib/i18n";

// Connectors retain their own consent prompts, storage policy and feature gates.
export function ZaloAccessNotice() {
  const vi = activeLocale() === "vi";
  return <div className="mb-3 grid gap-2 text-[13px] leading-[19px] text-ink-secondary">
    <p>{vi ? "Khuyến nghị dùng API chính thức của Zalo do bạn sở hữu hoặc được ủy quyền." :
      "We recommend the official Zalo API for an account you own or are authorized to manage."}</p>
    <details>
      <summary className="cursor-pointer text-ink">{vi ? "Quyền truy cập và trách nhiệm" : "Access and responsibilities"}</summary>
      <p>{vi ? "Dùng mã Bot Manager cho Zalo Bot. OA OpenAPI cần ứng dụng và quyền OA tương ứng. Mua gói không tự cấp quyền cho StartupBot. Không nhập mã bí mật vào chat." :
        "Use a Bot Manager token for Zalo Bot. OA OpenAPI requires an approved app and OA permissions. A paid plan does not grant StartupBot access. Keep secrets out of chat."}</p>
      <p>{vi ? "Bạn chọn tài khoản và quyền kết nối. Hãy thông báo cho khách, lấy sự đồng ý cần thiết và kiểm tra phí, dữ liệu cùng người nhận trước khi gửi. Có thể ngắt liên kết tại đây hoặc thu hồi quyền trên Zalo." :
        "You choose which account and permissions to connect. Notify customers, obtain any required consent and check costs, data and recipients. Disconnect here or revoke permission in Zalo."}</p>
      <p>{vi ? "StartupBot là dịch vụ độc lập. Trong phạm vi pháp luật cho phép, StartupBot không chịu trách nhiệm về việc bạn sử dụng trái quyền hoặc nhập sai dữ liệu. Các nghĩa vụ bảo vệ dữ liệu và trách nhiệm bắt buộc vẫn áp dụng." :
        "StartupBot is independent. To the extent permitted by law, StartupBot is not responsible for your unauthorized use or incorrect input. Mandatory data protection and other legal responsibilities still apply."}</p>
    </details>
  </div>;
}
