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

Máy build đọc STARTUPBOT_FIREBASE_DIR hoặc mặc định dùng ~/Library/Application Support/StartupBot Analytics. Bên dưới là production và qa, mỗi thư mục chứa google-services.json và GoogleService-Info.plist lấy từ Firebase Project settings → General. Không thêm các tệp này vào Git.

Workflow Internal package verification chỉ lấy bốn GitHub Actions Secrets khi chạy trực tiếp trên main và bản checkout trùng github.sha. Tên là STARTUPBOT_FIREBASE_ANDROID_PRODUCTION_B64, STARTUPBOT_FIREBASE_ANDROID_QA_B64, STARTUPBOT_FIREBASE_IOS_PRODUCTION_B64 và STARTUPBOT_FIREBASE_IOS_QA_B64. Mỗi giá trị là Base64 một dòng của tệp tương ứng. Khi đổi cấu hình, cập nhật cả máy build và secret. Các job chỉ nhận giá trị cần cho nền tảng đó. Bản nội bộ nhánh khác chạy trên runner sạch không nhận cấu hình, không dùng để phát hành.

- Electron bản đóng gói dùng production. Chạy từ mã nguồn chỉ gửi tới QA khi STARTUPBOT_GA4_QA=1 và có sự đồng ý. Không gửi khi có CI hoặc OMB_SMOKE_TEST=1.
- Android Release đọc production, Preview đọc qa. APK Debug không nhận cấu hình. Gradle kiểm tra mã dự án, ứng dụng và tên gói.
- iOS chạy xcodegen generate trước build. Release cho thiết bị đọc production. Debug và Simulator đọc qa. Muốn gửi thử cần STARTUPBOT_GA4_QA=1 và bật chia sẻ. Dùng -FIRDebugEnabled để xem DebugView.
- Thiếu cấu hình production thì build Release dừng. Ngoại lệ cho bản nội bộ chưa ký khi STARTUPBOT_INTERNAL_OFFLINE=1. STARTUPBOT_FIREBASE_REQUIRED=1 bắt buộc cấu hình kể cả bản nội bộ. Workflow kiểm tra trực tiếp tệp đã đóng gói trước khi tải lên. Chạy python3 scripts/test-firebase-build.py để kiểm tra cách chọn tệp. Không dùng hồ sơ cá nhân hoặc bật thu thập production để thử.
- Tắt chia sẻ mặc định. Desktop dùng Settings → Privacy, chịu thêm hạn chế của máy và máy chủ. Android và iOS dùng Settings → Privacy trên thiết bị. Khi tắt, SDK ngừng thu thập và đặt lại dữ liệu Analytics cục bộ. Dữ liệu đã gửi tuân theo thời hạn giữ dữ liệu trên GA4.

## Từ điển sự kiện

| Sự kiện | Ý nghĩa |
|---|---|
| file_download | Nhấp vào liên kết tải trên thẻ hệ điều hành. target_os thuộc macos, windows, linux, ios, android. Mở bản web trên iPhone không tính. |
| app_first_open, app_updated | Lần khởi chạy đầu hoặc thay đổi phiên bản ghi nhận được trên desktop có đồng ý. |
| app_opened | Khởi động đo lường trong ứng dụng. Có thể xảy ra khi vừa cấp quyền. |
| desktop_engagement | Thời gian cửa sổ có focus, đo theo từng đoạn tối đa 60 giây. |
| first_visit, first_open, app_update, session_start, user_engagement | Google tag và Firebase tự ghi theo điều kiện của SDK và nền tảng. |
| message_sent | Gửi tin từ luồng chat. Tạo bản nháp bằng gói StartupBot chỉ tính vào `ai_turn` nếu đã bật thống kê AI. Không có nội dung, tên, người nhận hay mã tin. |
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

## Kiểm tra từ bản 1.0.3 trở đi

- Desktop dùng chung mã đo cho macOS, Windows và Linux. Tạo tệp trống `~/.startupbot-exclude-analytics` (Windows dùng thư mục hồ sơ người dùng) và khởi động lại để loại trừ máy nội bộ khỏi luồng production. Tệp này nằm ngoài bộ cài. Khi chạy bản đóng gói từ công cụ tự động, đặt `STARTUPBOT_ANALYTICS_EXCLUDE=1` trước khi mở. Không dựa vào việc tiến trình mở qua Finder sẽ kế thừa biến môi trường. Không đưa tên, email, mã máy hay dấu loại trừ vào gói phân phối.
- iOS dùng bộ đếm gốc của Firebase. Bản thử, TestFlight, thiếu biên nhận hợp lệ và XCTest không được gửi vào production. Khi kiểm tra từ App Store, tắt Help improve StartupBot trên thiết bị nội bộ trước khi sử dụng. Kiểm tra lại lựa chọn sau khi cài lại hoặc đổi thiết bị. Tắt analytics không xóa dữ liệu lịch sử.
- Với từng phiên bản, thử cài sạch, mở lần hai và nâng cấp giữ hồ sơ trong môi trường cô lập. Desktop chỉ gửi app_first_open ở lần mở đầu đủ điều kiện, app_updated khi phiên bản thay đổi. Kiểm tra bản nâng cấp từ 1.0.2 bằng last-run-version.json. Không dùng số lần tải, số lần nâng cấp hay tổng các ngày để tính người dùng duy nhất. iOS dùng first_open và app_update tự động.
- Chọn đúng stream Desktop hoặc iOS trong GA4 và tách theo hệ điều hành. Đọc Active users của cả kỳ, tổng User engagement tính bằng giây chia 60 ra phút. Không cộng thời gian từ các dòng khác vào tổng. Kiểm tra cửa sổ hoạt động, mất tiêu điểm, quay lại, nền và tắt chia sẻ. Chạy thử với dự án QA riêng và kiểm tra DebugView. Không bắn sự kiện giả vào production.
- Báo cáo là phần đo được từ thiết bị đồng ý. Một người có thể có nhiều thiết bị. Cài lại, xóa hồ sơ, mất mạng, thoát đột ngột, thiết bị ngủ hoặc đổi lựa chọn chia sẻ có thể ảnh hưởng số đo. Không truy ngược dữ liệu trước khi có quyền chia sẻ.

## Báo cáo nội bộ về model AI trên desktop và iOS

Trên iOS, cả hai tùy chọn chỉ nằm trong Settings → Privacy. Màn hình chào, đăng nhập và ghép máy không hỏi quyền thống kê. Trên thiết bị mới, ứng dụng chỉ gửi dữ liệu sau khi người dùng đồng ý. Những lần mở sau tự áp dụng lựa chọn đã lưu. Người dùng phải bật riêng quyền chia sẻ chi tiết AI. Tắt thống kê chung cũng xóa lựa chọn chia sẻ AI. Không ghi nhận lượt AI đang xử lý khi người dùng đổi tài khoản hoặc tắt rồi bật lại quyền. Không gửi bù lịch sử.

Tách theo luồng và phiên bản trước khi so sánh. Bản iOS 1.1.8 build 28 chưa gửi `ai_turn`. Với bản có hỗ trợ, các lượt dùng API riêng ghi nhận phản hồi, lỗi hoặc ngắt. Chỉ ghi nhận token khi nhà cung cấp trả số hợp lệ và chỉ dùng chi phí do OpenRouter trả về. Các gói Mobile Plus và StartupBot ghi nhận kết quả đã xác nhận, không suy ra token, chi phí hay số lần gọi công cụ từ số dư. Không so sánh tỷ lệ lỗi của các gói này với API trực tiếp. Lượt gửi từ điện thoại qua máy tính ghép nối được đo ở nơi thực thi để tránh đếm đôi.

Khi kiểm tra trên máy giả lập mới, dùng cấu hình Firebase QA đã xác minh, kiểm tra lần đầu khi chưa bật chia sẻ rồi bật từng quyền. Xác nhận không có `ai_turn` khi chỉ bật thống kê chung. Thử rút quyền giữa lượt và kiểm tra lại sau khi mở ứng dụng. Không dùng hội thoại thật để chạy thử.

Trên iOS, quyền thống kê AI chi tiết gắn với tài khoản đang dùng trên thiết bị. Khi đăng xuất hoặc đổi tài khoản, phải bật lại quyền này. Kiểm tra tin bị chặn tại máy không phát sự kiện, bản nháp không phát `message_sent` và phản hồi hết giới hạn dù chưa có chữ vẫn được tính là `interrupted`. Với API riêng và gói StartupBot, tên model thể hiện lựa chọn trong ứng dụng. Bộ định tuyến có thể dùng model khác khi xử lý.

Trong Admin → Custom definitions, dùng các trường cấp sự kiện dưới đây cho `ai_turn`. Tạo riêng trên QA trước khi cấu hình property thật. Dùng lại 7 chiều và 7 chỉ số này khi nâng phiên bản. Chỉ cho người cần phân tích truy cập. Không cấp quyền GA4 cho bên nhận bản tin.

| Trường | Ý nghĩa |
|---|---|
| ai_model, ai_engine | Model trong danh mục công khai kèm ứng dụng và bộ chạy. Tên riêng hoặc chưa hỗ trợ vào nhóm other. Bộ chạy không xác nhận nhà cung cấp cuối cùng. |
| ai_trigger | owner, bot, routine, helper. Đây là nguồn khởi chạy. Không suy luận nội dung tác vụ. |
| ai_outcome | ok, error, interrupted, ended hoặc unknown. Thành công kỹ thuật chưa xác nhận người dùng hài lòng. |
| ai_tokens | complete, partial, unavailable. Tách lượt thiếu dữ liệu. |
| ai_billing, ai_price_source | metered, subscription hoặc unknown và reported, estimated hoặc unknown. |
| ai_input, ai_cached, ai_output | Chỉ số số nguyên. Input đã gồm phần cache. Tổng token bằng input cộng output. |
| ai_tools, ai_tool_errors, ai_duration_ms | Lần gọi công cụ, lỗi, thời gian xử lý của lượt tính bằng mili giây. Tách khỏi thời gian người dùng tương tác. |
| ai_cost_microusd | Số nguyên, chia 1.000.000 để ra USD. Tách riêng từng nhóm giá và phương thức thanh toán. Không suy ra hóa đơn hoặc chi phí của StartupBot. |

Trong Explore, lọc theo tên sự kiện và luồng desktop production. Xem Event count và Total users theo model, sau đó tách theo nguồn khởi chạy và hệ điều hành. Báo cáo độ tin cậy dùng số lượt ok chia cho tổng ok và error, ghi riêng số lượt bị ngắt và không rõ kết quả. Tỷ lệ có giá bằng số lượt có nguồn giá xác định chia tổng lượt. Phân tích giá theo lượt đo được và nêu tỷ lệ thiếu. Đối soát chi phí công ty bằng hóa đơn và sổ thanh toán riêng.

Một lượt là một dòng ghi nhận mới của bộ chạy, có thể là bước phụ trong tác vụ lớn. Chỉ tính khi desktop và chia sẻ chi tiết đã bật. Không đọc lại lịch sử. Bỏ qua dòng gắn email hoặc nguồn user, máy nội bộ bị loại trừ và máy chủ độc lập. Không dùng mẫu này để suy ra tất cả khách hàng hoặc thị phần toàn ngành. Số người theo từng model có thể trùng nhau. Không cộng số người giữa các hàng.

Trước khi công bố, xác nhận phạm vi đồng ý và thông báo quyền riêng tư phù hợp với mục đích công bố. Chỉ dùng thống kê tổng hợp, không chia sẻ mã người dùng hay bản ghi từng lượt. Đề xuất ngưỡng nội bộ tối thiểu 30 người mỗi nhóm, kiểm tra thêm nguy cơ nhận diện từ nhóm nhỏ và từ chênh lệch giữa các kỳ. Ghi rõ thời gian, nền tảng, cỡ mẫu, số liệu thiếu và phương pháp.
