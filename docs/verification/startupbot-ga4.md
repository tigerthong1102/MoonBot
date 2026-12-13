# StartupBot · GA4

## Phạm vi và cấu hình

| Nguồn | Production 569434054 | QA 569504359 |
|---|---|---|
| Website, Blog, News | 16535972235 · G-Y867MBHCYT | G-68HNFBDDV7 (chỉ fixture) |
| Electron | 16539629114 · G-Z99Z5F09KX | G-68HNFBDDV7 |
| iOS | 16539598445 · ai.startupbot.ios | ai.startupbot.ios trên Firebase QA |
| Android | 16539610376 · ai.startupbot.android | ai.startupbot.android.preview |
| Firebase Spark | startupbotai | startupbot-qa-isolated-tests |

GA4 dùng website công khai cho hành trình marketing. Desktop chạy Google tag trong WebContentsView riêng, không có preload và không truy cập DOM ứng dụng. Host desktop.startupbot.ai do Electron trả cục bộ. Không cần DNS, Measurement Protocol hoặc API secret. Không bật Enhanced Measurement trên hai web stream production. Không bật Google Signals hay cá nhân hóa quảng cáo.

Trong Firebase Project settings → General tải cấu hình đúng app. Các tệp bị Git bỏ qua. Nạp lại trong mỗi checkout hoặc pipeline phát hành trước khi build. Chỉ đưa tệp của đúng môi trường vào build.

- Electron bản đóng gói dùng production. Chạy từ mã nguồn chỉ gửi tới QA khi STARTUPBOT_GA4_QA=1 và có sự đồng ý. Không gửi khi có CI hoặc OMB_SMOKE_TEST=1.
- Android dùng android/app/src/release/google-services.json hoặc android/app/src/preview/google-services.json. Gradle xác nhận project và app ID. Debug tắt. Preview chỉ chấp nhận QA.
- iOS dùng ios/App/GoogleService-Info.plist trước xcodegen generate. Release chỉ cho phép app ID production trên thiết bị. Debug hoặc Simulator cần plist QA và STARTUPBOT_GA4_QA=1. Thêm -FIRDebugEnabled để xem trong DebugView. Không dùng chung thư mục build giữa QA và production.
- Thiếu cấu hình thì ứng dụng vẫn hoạt động. Xác minh lại ID trong sản phẩm build trước khi phát hành. Không dùng profile cá nhân để kiểm thử. Không chạy smoke trên bản phát hành đã bật thu thập.
- Tắt chia sẻ mặc định. Desktop dùng Settings → Privacy, chịu thêm hạn chế của máy và máy chủ. Android và iOS dùng Settings trên thiết bị. Khi tắt, SDK ngừng thu thập và đặt lại dữ liệu Analytics cục bộ. Dữ liệu đã gửi tuân theo thời hạn giữ dữ liệu trên GA4.

## Từ điển sự kiện

| Sự kiện | Ý nghĩa |
|---|---|
| file_download | Nhấp vào liên kết tải trên thẻ hệ điều hành. target_os thuộc macos, windows, linux, ios, android. Mở bản web trên iPhone không tính. |
| app_first_open, app_updated | Lần khởi chạy đầu hoặc thay đổi phiên bản ghi nhận được trên desktop có đồng ý. |
| app_opened | Khởi động đo lường trong ứng dụng. Có thể xảy ra khi vừa cấp quyền. |
| desktop_engagement | Thời gian cửa sổ có focus, đo theo từng đoạn tối đa 60 giây. |
| first_visit, first_open, app_update, session_start, user_engagement | Google tag và Firebase tự ghi theo điều kiện của SDK và nền tảng. |
| message_sent | Gửi tin từ luồng chat. Không có nội dung, tên, người nhận hay mã tin. |
| bot_created, connector_connect | Tạo bot và kết quả luồng kết nối desktop. Sự kiện kết nối có thể bao gồm lần thử thất bại. |
| call_started, group_call_started, room_created, onboarding_completed | Bắt đầu cuộc gọi, cuộc gọi nhóm, tạo phòng, hoàn tất hướng dẫn trên desktop. |
| mcp_connected, mcp_apps_changed | Kiểm tra và bật máy chủ MCP thành công, thay đổi thiết lập MCP Apps. |
| computer_started, computer_sharing_enabled | Yêu cầu chạy hoặc khởi động máy cục bộ thành công, lưu thiết lập chia sẻ máy tính có bật quyền. |
| automation_started | Người dùng chạy lịch thủ công và ứng dụng báo đã bắt đầu. |
| computer_use_opened, automations_opened, ai_twin_opened | Mở trang máy tính, lịch tự động hoặc AI Twin. |
| agent_profile_opened, connectors_opened, local_twin_opened | Mở hồ sơ agent, kết nối, AI Twin cục bộ trên điện thoại. |

Các số đếm mở trang không đại diện cho số tác vụ hoàn thành. GA4 tính người dùng hoạt động, phiên, mức độ tương tác và retention theo định danh và tín hiệu nhận được. Không cộng số người dùng duy nhất của từng stream. Desktop là web stream, dùng app_os để tách hệ điều hành. Các custom dimensions cấp sự kiện là target_os, app_os, product_version, surface và environment. Dùng App version của Firebase cho mobile.

User-ID là SHA-256 có tiền tố riêng của Analytics trên mã mobile đã băm từ origin và ID tài khoản. Desktop cần STARTUPBOT_ACCOUNT_CHAT_ORIGIN hoặc STARTUPBOT_MOBILE_ORIGIN trùng origin đăng nhập mobile và cùng ID từ dịch vụ tài khoản. Nếu không có origin chung thì không thể đối soát liên thiết bị. Không lấy email làm ID. Website công khai không có User-ID. Lượt tải, lượt cài đặt và người đăng nhập là ba tập khác nhau. Bản cài ngoại tuyến, người không đồng ý, trình chặn và dữ liệu bị mất khi đóng ứng dụng làm giảm độ phủ. Theo dõi retention theo cohort riêng cho người đồng ý, chờ đủ ngày quan sát và ghi rõ mẫu số khi báo cáo.

## Xác minh

Kiểm tra Realtime hoặc DebugView trên property QA. Thử từ chối, bật, tắt, khởi động lại, đổi tài khoản và chế độ ngoại tuyến. Dùng fixture trống. Chỉ chuyển sang đếm production khi có lưu lượng thật. Báo cáo GA4 có thể trễ so với Realtime. Kiểm tra khai báo quyền riêng tư trên App Store và Google Play trước khi phân phối.

- [Google tag](https://developers.google.com/analytics/devguides/collection/ga4/reference/config)
- [Kiểm soát thu thập trên Firebase](https://firebase.google.com/docs/analytics/configure-data-collection)
- [DebugView](https://firebase.google.com/docs/analytics/debugview)
