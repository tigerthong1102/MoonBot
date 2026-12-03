# Đối chiếu nhiệm vụ Mobile Standalone

Đối chiếu file giao việc ngày 28/11/2026. Các mục dưới đây bám theo số trong bản gốc. [Báo cáo founder và liên kết PR](startupbot-mobile-standalone-final-report.md) · [Quyết định kiến trúc](../architecture/mobile-standalone-assessment.md)

**Ưu tiên trải nghiệm trên điện thoại.** Bản pilot giữ ba điểm vào trên màn hình hiện có của mỗi nền tảng. Luồng độc lập dùng màn hình chat gốc SwiftUI và Compose sau khi xác minh email. Bản web dùng cùng gateway. [Báo cáo founder](startupbot-mobile-standalone-final-report.md)

Khi đồng bộ MausBot, màn hình hội thoại, ô soạn tin và thẻ chọn thiết bị tiếp tục dùng các component SwiftUI và Compose hiện có của StartupBot. Luồng OTP bổ sung một điểm đăng nhập. Gateway trả về đúng cấu trúc hội thoại mà hai app đang đọc. Bản xem trước Safari chỉ phục vụ pilot trước khi có bản ký iOS.

Kiểm thử bàn phím hệ thống và trình đọc màn hình trên thiết bị vật lý vẫn còn mở.

Các trạng thái trong bảng dưới đây là kết quả lịch sử của đợt trước, không tự động chứng nhận commit hoặc bản phát hành hiện tại.

## Kiểm thử tích hợp ngày 03/12/2026

Nhánh kiểm thử `integration/mobile-proof`, tại mã `35de8c6f5`, ghép các thay đổi của PR #192, #193, #194, #196, #198–#205; đây là nhánh thử, chưa merge vào main. Đã chạy 652 test Android core và 1.011 test Android app, build APK debug, 69 test fixture gateway và build Swift core; kiểm tra cú pháp các màn hình Swift đã thay đổi. XCTest chưa chạy được vì máy chỉ có Command Line Tools, không có module XCTest; chưa kiểm thử iOS simulator, thiết bị thật, issuer hay provider thật. Kết quả này không bao gồm scheduler thử nghiệm PR #206 và không chứng nhận bản phát hành.

Android emulator API 35, 320×640 ở nhánh tích hợp `61200db25`: APK debug cấu hình CA và HTTPS fixture đăng nhập `alice@example.test`, mở lịch sử rồi thử xóa. Hủy giữ nguyên một lượt; lease ghi giả đang hoạt động hiện yêu cầu chờ; xác nhận xóa còn 0 lượt và roster không còn tiêu đề cũ, trong khi giao dịch ví giả vẫn `settled`, 100 microUSD. [Biên nhận fixture](/tmp/startupbot-integrated-smoke/exact-receipt.json). Không dùng issuer, provider hoặc tài khoản thật.

Các phần bổ sung trên nhánh thử gồm khôi phục đăng nhập Android, thông báo lỗi OTP, khôi phục phiên Android, stream/stop native, khôi phục khoản giữ trước dispatch, xóa lịch sử độc lập có xác nhận, đăng xuất Android, nhập `.txt`/`.md` vào bản nháp trên Android và iOS, và chọn model theo hội thoại. Model được cấu hình bởi operator; kiểm thử hai kết nối SQLite và review độc lập đã kiểm tra thay đổi khóa BYOK và gửi lại `sendId` không làm đổi payer hoặc thu tiền hai lần. Lời nhắc web #206 đã được review độc lập, bổ sung vào nhánh tích hợp `65c3e6b1f`; 125 test fixture mobile/gateway đạt trên nhánh ghép này. Lời nhắc không chạy AI và không gửi push. Sau đó đã ghép main `48e2f65f9`; các thay đổi main này không chạm mã mobile.

### Cập nhật mã tích hợp `9762abfb4`

Đã ghép thêm Today và lời nhắc native (#207), chuyển bản nháp Desktop có chọn máy (#208), CSV UTF-8 vào bản nháp (#209), và hai bản sửa phát hiện khi kiểm tra tương tác. Trên mã này, 170 test fixture mobile/gateway, 652 test Android core và 1.015 test Android app đạt; APK debug build thành công. Swift core build và kiểm tra cú pháp màn hình đạt; chưa chạy XCTest hoặc iOS simulator. Kết quả giả lập ở trên thuộc mã `61200db25`, trước các thay đổi bổ sung, không được coi là kiểm thử thiết bị của mã mới.

Reviewer độc lập đã kiểm tra lại việc thu hồi phiên bên trong giao dịch tiếp nhận và tính idempotent khi một lượt cần Desktop có model được chọn. Sau khi giao dịch tiếp nhận đã kết thúc, việc quyết toán của lượt đã gửi phải tiếp tục. Yêu cầu đã rời gateway tới broker không thể thu hồi tức thời bằng giao dịch SQLite; broker xác thực riêng khi nhận. Việc nhấn Hủy trong lúc chọn máy, thu hồi quyền và xóa/tạo lại hội thoại đã có fixture điều khiển thứ tự. Đây là bằng chứng nội bộ, chưa thay thế CI cuối, thiết bị thật hoặc nhà cung cấp thật.

### Đo lại tốc độ và chi phí bằng fixture

Trên `f7a10853c`, benchmark SQLite với 3 triệu lượt đã quyết toán trong RAM chạy năm lần cùng tiến trình: truy vấn cũ 182,531–184,355 ms; truy vấn dùng tổng ngày 0,063–0,172 ms; kết quả ngày/tháng giống nhau. Fixture HTTP stream với provider giả chạy 32 tài khoản đồng thời × 4 lượt: 128/128 hoàn tất, 128 lượt `settled`, P50/P95/P99 chunk HTTP đầu 91/116/117 ms. Không so P95 với lần lịch sử như một kết luận trước/sau vì tải nền và điều kiện máy chưa được kiểm soát. [Script SQLite](../../scripts/testing/mobile-budget-benchmark.mjs) · [Fixture HTTP](../../scripts/testing/mobile-chat-load.mjs)

Mô phỏng giá trong script, với 30 lượt/người/tháng, 1.000 token vào, 250 token ra và 80% dùng ví managed, tính 19,20 USD/1.000 MAU/tháng chỉ cho inference managed. Đây không phải hóa đơn thật và chưa gồm hạ tầng, đối soát, thuế hoặc store fee. Chưa đo thời gian mở app, bấm gửi tới chữ đầu trên điện thoại qua WAN, pin hay chi phí provider thật. [Script mô phỏng](../../scripts/testing/mobile-cost-simulation.mjs)

### Trích đoạn có nguồn trên bản tích hợp `e1733aec7`

Web, Android và iOS có thể cho người dùng chủ động chọn một đoạn trong lượt chat standalone đã hoàn tất, xác nhận lưu, mở lại nguồn và quên từng đoạn. Dữ liệu được ràng buộc theo tài khoản, phiên bản lịch sử và nguồn; xóa nguồn xóa trích dẫn liên quan. Các màn hình đang mở kiểm tra lại quyền/nguồn định kỳ; khi xác minh thất bại, nội dung cũ bị ẩn. Review độc lập đã kiểm tra các trường hợp xóa/tạo lại nguồn, đổi tài khoản, đưa app xuống nền và khoảng UTF-16/emoji. Mất mạng tạm thời có thể yêu cầu đóng và mở lại bộ chọn. Các đoạn này không tự huấn luyện, không tự đồng bộ dữ liệu tổ chức và không thay thế toàn bộ AI Twin hay Second Brain.

**AI Twin standalone còn chặn ở quyền truy cập và kho dữ liệu.** Rà mã tại `e94ac7735` cho thấy Android và iOS gọi `GET /api/ai-twin` và `POST /api/ai-twin/{lookup,preview}`. Backend desktop yêu cầu thiết bị ghép đôi còn quyền và chủ Twin đã bật truy cập điện thoại. Gateway standalone xác thực ID tài khoản. Quyền lưu đoạn trích ở #210/#211 chỉ áp dụng cho thao tác lưu. [Android](../../android/core/src/main/kotlin/com/openmausbot/companion/core/Client.kt) · [iOS](../../ios/Sources/CompanionCore/Client.swift) · [Quyền của host](../../server/host/ai-twin.ts) · [Kiểm tra quyền từng route](../../server/routes/ai-twin.ts) · [Gateway standalone](../../apps/ai-pilot/mobile.mjs)

Kho hiện tại ghi `owner: "desktop-owner"` và lưu profile theo workspace trong `profile.json`. Thay tệp nguyên tử bảo vệ từng lần ghi, nhưng hai worker vẫn có thể đọc cùng revision trước khi ghi. Để mở cho standalone, cần kho Twin tách theo tài khoản, quyền riêng có thể thu hồi và kiểm tra quyền cùng revision trong giao dịch ghi. Native cũng cần luồng tạo profile và quản lý quyền. Điều kiện xác minh gồm hai tài khoản, hai gateway ghi đồng thời và thu hồi quyền giữa yêu cầu. Phần này mới được rà mã; #195 vẫn là phạm vi thay đổi riêng. [Kho và revision](../../server/ai-twin.ts) · [Phiên standalone](../../apps/ai-pilot/mobile-sessions.mjs)

Trên mã `e1733aec7`, 180 test mobile/gateway, 652 test Android core và 1.021 test Android app đạt; build APK debug và Swift core đạt, các màn hình Swift thay đổi qua kiểm tra cú pháp. Chưa có XCTest/simulator iOS, thiết bị vật lý, live provider hoặc CI cuối cho tổ hợp mã này. [PR backend/web #210](https://github.com/tigerthong1102/MoonBot/pull/210) · [PR native #211](https://github.com/tigerthong1102/MoonBot/pull/211)

### Chuẩn bị build phát hành

Android: trên mã tích hợp `e1733aec7`, đã build AAB Release chưa ký (22.445.310 byte), `jarsigner` xác nhận unsigned và `bundletool validate` 1.18.3 thành công. SHA-256: `5062dbf77239738c7298eb007e93500a8ede9317130a37fd66944d469793d742`. Đây không phải gói đã ký, chưa có cấu hình Play, mua hàng hay kiểm thử điện thoại thật. [AAB fixture](/Users/thong/.codex/worktrees/mobile-release-smoke-isolation/MoonBot/android/app/build/outputs/bundle/release/app-release.aab)

iOS: máy chỉ có Command Line Tools, chưa có Xcode hoặc simulator runtime; không có bằng chứng build iOS trên mã tích hợp này. [PR #213](https://github.com/tigerthong1102/MoonBot/pull/213) bổ sung bảo vệ script smoke và kiểm tra cấu trúc/gói unsigned; đã ghép vào nhánh tích hợp và chạy lại 5/5 fixture, reviewer độc lập đã kiểm tra nhưng chưa chạy simulator thật trên HEAD đó. Kiểm tra này không thay thế thử thiết bị, ký, kiểm policy hoặc phát hành.

### Thử nhập PDF theo trang

Android API 35 trở lên: trên `8296cf3fd`, người dùng có thể chọn trang PDF, phóng từng vùng 2×/4×, xem ảnh và chữ nhúng rồi chủ động thêm chữ vào bản nháp. Worker xử lý dưới UID cô lập, giới hạn đầu vào/ảnh và tự kết thúc khi treo. 1.675 test core/app đạt; instrumentation API 35 kiểm worker, trang chữ, trang chỉ có ảnh, phóng vùng, hủy và timeout. Smoke dùng email/gateway giả giữ `Fixture total -42` trong bản nháp và số lượt server không đổi sau Hủy và Thêm. Không có OCR, không bảo đảm trích đủ bảng/ảnh hoặc xác minh số liệu; chưa kiểm thiết bị vật lý và luồng văn bản cũ trên API 26–34. [PR #215](https://github.com/tigerthong1102/MoonBot/pull/215)

Android 14/API 34: cùng APK `8296cf3fd` cài, mở và đăng nhập thành công vào gateway fixture, hiển thị danh sách hội thoại. UIAutomator bị hệ thống dừng mã 137 trước khi kiểm tra menu; chưa xác nhận được nhập TXT/CSV hoặc gate PDF. API 26–33 chưa chạy. Nhật ký tạm nằm tại `/tmp/android14-import-qa/`.

iOS: [PR #214](https://github.com/tigerthong1102/MoonBot/pull/214) còn BLOCKED sau review vì chưa chứng minh giới hạn tài nguyên khi PDFKit mở/vẽ tài liệu và khả năng đọc bảng ở ảnh thu nhỏ. Chưa ghép vào nhánh tích hợp. Việc xem PDF bằng trình hệ thống không tương đương trích xuất và kiểm toán chứng từ.

### XLSX: nền tảng ngoại tuyến, mobile chưa hoàn tất

[PR #216](https://github.com/tigerthong1102/MoonBot/pull/216) đọc một ô có nguồn trong tập con XLSX chỉ có giá trị, giữ số nguyên văn và SHA-256 của workbook, từ chối công thức, styles và các trường hợp hiển thị/nguồn chưa chứng minh. Trên `21a1bae3b`, 16 test và kiểm tra TypeScript server đạt; review độc lập 11 test. Sau khi ghép worker vào nhánh tích hợp, đã chạy lại 16 test và TypeScript server với bộ phụ thuộc khớp lockfile, đều đạt. Không có API hoặc giao diện mobile. [PR #217](https://github.com/tigerthong1102/MoonBot/pull/217) chỉ thử worker cô lập với dữ liệu giả: không mạng, rootfs chỉ đọc, cgroup 192 MiB, swap 0 và 32 PID; giá trị `-0012.50` được giữ nguyên. Không suy ra trần bộ nhớ trong mọi tình huống hay trạng thái production từ fixture này.

Để nhận XLSX thật, còn thiếu adapter production có xác thực tiến trình qua socket, quota người dùng/toàn hệ thống trước khi đọc nội dung, và bằng chứng ingress không đệm hoặc ghi tệp vào log/đĩa. Chưa có giao diện đồng ý gửi workbook hay luồng ô hoàn chỉnh. Fixture Node `da7d50c19` chỉ trả 501 trước `100 Continue`; chưa ghép vì không xử lý được tài liệu. Không tính XLSX là hoàn tất.

### CI và bản dịch

Lỗi `activePackComplete` ở CI cũ của #203/#204/#205 xuất phát từ ba khóa `pt-BR` còn thiếu. Đã bổ sung và cập nhật các nhánh phụ thuộc; riêng nhánh tích hợp còn bổ sung các khóa lời nhắc, bàn giao và trích đoạn, chạy lại 36/36 test i18n đạt. Kiểm tra cuộn trong browser smoke đã đổi sang chờ chuyển động thực tế, giữ các assertion; test tập trung đã đạt trên Chrome macOS. Các head mới vẫn cần CI Ubuntu, Android và iOS riêng. Lỗi Openbox và mất JPEG trên CI Ubuntu trước đó chưa đủ log để kết luận nguyên nhân hoặc coi là đã sửa.

### Kiểm thử iOS sau khi cài Xcode

Ngày 03/12 đã cài Xcode 27.2 và iOS 27.2 Simulator từ Apple. Với mã tích hợp `6ca246ced` và một sửa test theo ngôn ngữ ở `6e25c4371`, `swift test` đạt 448/448; `xcodebuild test` trên iPhone 17 Simulator đạt 37/37 test app và 1/1 test onboarding tiếng Việt. Build dùng origin giả `mobile.example.invalid` và không xác minh gửi OTP, chat thật hoặc dịch vụ thật. Lượt đầu có một assertion cố định tiếng Anh không phù hợp locale Việt; đã sửa assertion và chạy lại toàn bộ nhóm thành công. Kết quả chi tiết ở `/tmp/startupbot-ios-integration-rerun.xcresult`. Chưa có bằng chứng điện thoại vật lý hoặc ký phát hành.

### Luồng iOS có gateway fixture

Trên iPhone 17 Simulator iOS 27.2, bản Debug QA từ mã `6ca246ced` đã đăng nhập bằng OTP giả qua HTTPS loopback, gửi chat và nhận `Xin chào`, tạo/xóa lời nhắc, lưu một trích đoạn, mở lại nguồn và quên trích đoạn. XCTest chạy lại đạt 1/1 tại `/tmp/startupbot-ios-qa-e2e-third.xcresult`. CA chỉ được tin bởi bản sao Debug Simulator của fixture, không thêm vào trust store máy. Hai lượt trước được sửa selector test (công tắc consent và nút trùng trong biểu mẫu); không tính là pass. Không dùng provider hay tài khoản thật, chưa kiểm thử thiết bị vật lý.

### Routine AI cá nhân và kiểm thử sau tích hợp

Web, Android và iOS trên nhánh tích hợp `c8a310fc4` đã nối Routine AI managed cá nhân: người dùng xem prompt, nhà cung cấp, model, giờ/múi giờ, lượt đầu, thời hạn, số lượt và trần giá trước khi xác nhận. Khóa cấp quyền có thể thu hồi; khi mất phản hồi app tìm biên nhận cũ trước khi thử lại. Backend kiểm quyền và hạn mức trước giữ tiền/dispatch, giữ riêng chi phí provider thực và mức trừ người dùng; lượt chưa rõ không tự gọi lại. Hai reviewer độc lập đã kiểm tra các race và fixture hai gateway. Không có BYOK theo lịch, push hoặc bằng chứng provider/ví thật. [PR backend #218](https://github.com/tigerthong1102/MoonBot/pull/218) · [PR native #220](https://github.com/tigerthong1102/MoonBot/pull/220)

Với mã `c8a310fc4`: 232 test gateway/i18n, 449 Swift core, 653 Android core và 1.026 Android app đạt; APK debug build thành công. Trên iPhone 17 Simulator, 37 test app đạt; onboarding tiếng Việt đạt khi dùng Simulator QA sạch. Lượt đầu tái sử dụng Simulator đã đăng nhập thất bại vì trạng thái fixture còn lại và không được tính là pass. Fixture HTTPS khác kiểm giao diện báo giá, đồng ý và thu hồi với ví/provider giả đạt 1/1 tại `/tmp/startupbot-ios-ai-routine-qa-rerun.xcresult`; chưa phát sinh inference hoặc thanh toán thật. [Fixture #221](https://github.com/tigerthong1102/MoonBot/pull/221)

Bản sửa audio iOS tại `5e1065d45` chỉ giải phóng audio session khi dictation đã kích hoạt thành công; test Simulator `SpeechDictationSessionTests` đạt; sau đó chạy toàn bộ 38 test app trên Simulator với mã `bf45757d4`, đều đạt. So cùng fixture #219 và iPhone 17 Simulator iOS 27.2, cảnh báo runtime tại luồng gửi chat từ 1 ở `6ca246ced` xuống 0 ở `874801dda`; lượt sau đạt cả test audio và luồng chat (2/2). Không kết luận chắc nguyên nhân chỉ từ một lượt và chưa thử micro thật. CI từ xa và thiết bị vật lý vẫn cần kiểm tra.

### Kiểm thử iPhone màn hình nhỏ

Ngày 03/12, iPhone SE (thế hệ 3) Simulator iOS 27.2: onboarding tiếng Việt đạt 1/1 và fixture HTTPS `#219` trên mã app `6ca246ced` đạt luồng OTP giả → chat → tạo/xóa lời nhắc → lưu/mở/quên trích dẫn (1/1). Kết quả lần lượt tại `/tmp/startupbot-ios-small-onboarding.xcresult` và `/tmp/startupbot-ios-small-e2e.xcresult`. Đây là Simulator với gateway/provider giả; chưa phải iPhone thật hoặc thử dịch vụ thật.

## 36 mục của nhiệm vụ

| Mục | Kết quả đã đối chiếu | Công việc còn mở |
|---|---|---|
| 1. Tiêu chuẩn | Chọn hệ thống tài khoản và ví hiện có, định lượng chi phí, dùng reviewer độc lập và dữ liệu thử. | Chưa có cohort khách hàng để đánh giá giá trị kinh doanh. |
| 2. Quyền hạn | Công việc nằm trong feature branches, draft PR và môi trường thử. | Phát hành, chi phí thật và dữ liệu khách hàng cần quyền riêng. |
| 3. Vấn đề onboarding | Companion cũ phụ thuộc host để chạy chat tác vụ. Người mới có điểm vào độc lập trên cả iOS và Android khi cấu hình HTTPS. | Chưa đo tỷ lệ bỏ onboarding. |
| 4. Bốn môi trường | Chat Mobile qua Internet, Desktop qua pairing cũ. Cloud và Local AI là các lựa chọn độc lập. | Chat ngoại tuyến và thực thi Cloud từ hội thoại Mobile chưa được triển khai. |
| 5. Audit | Đã kiểm tra source native, Desktop, issuer, ví, registry, Inbox, giấy phép và upstream. | Chưa chứng nhận mọi bản phát hành hay khả năng phục hồi trên máy khách. |
| 6. Phản biện | ADR ghi lựa chọn shared gateway, native/browser, phân quyền, guest, chi phí và rollback. | Chất lượng model, tỷ lệ quay lại và hiệu quả kinh doanh cần pilot thật. |
| 7. Universal Account | OTP, ID bất biến, owner được issuer xác minh, nhiều phiên, liệt kê và thu hồi một hoặc tất cả phiên. Nhánh Android đăng xuất yêu cầu thu hồi đúng bearer trước khi xóa local, báo khi server chưa xác nhận; fixture kiểm phiên khác, lỗi lưu trữ và hủy giữa các bước ghi. Chủ tài khoản có thể xác nhận xóa lịch sử chat độc lập trong SQLite của gateway (K8). | Chưa kiểm issuer thật hoặc dừng cưỡng bức tiến trình giữa các bước; chưa có refresh token riêng ở Mobile, quy trình mất quyền truy cập email, liên kết SSO, MFA hoặc xóa account xuyên subsystem. |
| 8. Onboarding | Email vào chat, credit hoặc trial, điều khiển provider trong phần tùy chọn. Ngày 03/12: Android giữ hộp đăng nhập, email và bước chờ mã sau khi tạo lại; OTP và sự đồng ý không được lưu. Khi kết quả gửi chưa rõ, người dùng có thể nhập mã đã nhận hoặc chủ động yêu cầu lại; không tự gửi lại. Bốn ca `MobileEmailLoginRestorationTest` đạt với host inline và gateway giả. APK preview đã được cài trên emulator Android 35: sau lỗi mạng và xoay ngang, email được giữ, có thể cuộn đến ô OTP và mở bàn phím; nút đăng nhập vẫn hiển thị. Một fixture TCP cô lập giữ kết nối TLS đang chờ khi xoay: màn hình khôi phục bước nhập mã và fixture chỉ ghi nhận một kết nối trong lần quan sát. | Fixture TCP dừng trước khi có request HTTP và không chứng minh gửi email; cần kiểm tra sau phản hồi gateway thành công, đọc màn hình và thiết bị vật lý. Chưa có bằng chứng dịch vụ thật hay CI trên commit cuối. |
| 9. Chat | Web có stream và stop. Native có retry định danh, lịch sử, tìm và chia sẻ hội thoại. Trên nhánh thử [#196](https://github.com/tigerthong1102/MoonBot/pull/196) và [#198](https://github.com/tigerthong1102/MoonBot/pull/198), fixture HTTP nhận từng phần trước khi lượt gửi hoàn tất, kết nối lại khôi phục đúng phần đang viết, Stop chỉ tác động đúng lượt. Android Robolectric hiển thị chữ và bấm Stop qua máy chủ giả; Swift core chạy fixture trên macOS. | Khi có chữ mới, mỗi kết nối xác minh lại với issuer tối đa khoảng 1,33 lần/giây (nhịp 750 ms). Fixture đo 4 lần trong 3,1 giây đang phát và 0 lần trong 1,6 giây nhàn rỗi. Còn thiếu số tải triển khai thật, CI cuối, nghiệm thu iOS simulator và thiết bị vật lý. Chọn model trong native đã có trên nhánh tích hợp; regenerate, xử lý file ngoài văn bản, thoại và memory cá nhân còn mở. |
| 10. Provider | Managed OpenRouter và OAuth PKCE cá nhân có ledger riêng, khóa phiên, cancellation và không tự đổi payer. | ChatGPT cần partner grant, Claude subscription không sử dụng. Chưa có live OAuth/inference; catalog nhiều model cần operator cấu hình giá và giới hạn, chưa có adapter Mobile cho mọi API. |
| 11. Execution Router | Text skill allowlist, chặn thao tác Desktop được nhận diện, từ chối runtime không được hỗ trợ trước inference. | Chưa có discovery khả năng host trực tuyến hoặc bộ định tuyến hiểu đầy đủ yêu cầu ngôn ngữ tự nhiên. |
| 12. Task state | Mobile turn có trạng thái DB running, complete, limited, interrupted. Nhánh Stop ghi ý định dừng trước ACK; fixture snapshot sau ACK và gateway mới kiểm tra phục hồi, retry cùng ID và hold chưa đối soát. | Pilot Stop chỉ hỗ trợ một tiến trình gateway trên mỗi tệp SQLite, kể cả lúc nâng cấp; chưa có shared cancellation đa worker. Desktop có receipt mở bản nháp; chưa có trạng thái thực thi chung với Cloud. |
| 13. Thiết bị | Registry theo owner và pairing companion hiện hữu. Phiên đăng nhập và credential máy có vòng đời khác nhau. | Danh sách Mobile chưa chứng minh online, capability hoặc quyền trên máy, chưa thử reconnect vật lý. |
| 14. Đồng bộ | Đồng ý lưu trước gửi, owner-scoped history, pagination, bảo vệ retry và giới hạn lịch sử. | Chưa có selective sync Desktop, merge conflict offline, export toàn account hoặc tự động hết hạn bản backup. |
| 15. Skill | Dùng lại hai skill văn bản trong catalog, giữ LICENSE, chặn skill ngoài allowlist, operator tạm dừng từng skill. | Chưa có manifest capability đa runtime hoàn chỉnh hoặc thực thi skill có approval qua Mobile. |
| 16. Chi phí | Hold trước gọi, settle/reconcile, quota, global cap, trial cohort, trial pause, kill switch, giới hạn input/output và concurrency. Nhánh khôi phục bổ sung fence lần thử trước inference; 118 test fixture kiểm tra crash, hai gateway, retry, Stop và đối soát giả. | Khoản đã hoặc có thể đã gửi vẫn giữ để đối soát; key provisioning chưa rõ cần kiểm tra provider. Chưa đủ mọi trục quota ngày/tháng theo token, provider/plan và mọi trường duration/reasoning/cache. Chưa kiểm hóa đơn provider thật hoặc CI trên commit cuối. |
| 17. Entitlement | Ví sandbox có credit, subscription, hủy/hoàn tiền; số dư khả dụng, expiry và chi phí BYOK có thể xem trong chat. | Chưa chốt giá, grace policy, store purchase hoặc restore; không coi đăng nhập là quyền inference. |
| 18. Local AI | Đánh giá Apple Foundation Models và LiteRT-LM. Đường Mobile hiện không tải model hoặc fallback sang cloud khi yêu cầu runtime local. | Chưa có runtime Mobile hoặc benchmark RAM, nhiệt, pin, tiếng Việt. |
| 19. Privacy/security | Kiểm owner, mã hóa credential, scope OAuth, consent nêu OpenRouter, giới hạn không có tool, kiểm phụ thuộc. Gateway từ chối xóa khi lượt chat đang chạy và bảo vệ hội thoại mới khi nhận lại yêu cầu xóa cũ. | Retention, export/xóa toàn tài khoản, threat model khi upload, device tests và các dependency advisory còn mở. |
| 20. Tài liệu | Chat chỉ gửi text; Inbox có hệ file riêng. Nhánh Android nhập `.txt`/`.md`/`.csv` UTF-8 từ bộ chọn hệ thống vào bản nháp có thể chỉnh sửa, không tự gửi; kiểm MIME, byte, đổi đích và xung đột mic trong fixture Robolectric. | iOS cũng có xem trước và nhập `.txt`/`.md`/`.csv` vào bản nháp trên nhánh tích hợp. Chưa kiểm bộ chọn thật trên thiết bị. Android API 35+ đã có xem trang PDF và trích chữ nhúng giới hạn như mô tả phía trên; iOS PDF còn chặn review. Chưa có OCR, parser XLSX hay file đính kèm lưu dài hạn; cần quota, ownership, expiry, isolation và kiểm phép tính tài chính trước phát hành tính năng. |
| 21. Quy mô | Đã đo tải HTTP, stream và SQLite, so sánh 3 triệu dòng, ghi P50/P95/P99. | Chưa đo SLO đa vùng, cold start thiết bị, pin, peak auth hoặc backup tại hạ tầng đích. |
| 22. Growth | Xác định các mốc activation/retention/pairing, chưa thu nội dung chat cho analytics. | Chưa có event pipeline consented hoặc số liệu cohort production. |
| 23. Vận hành | Request ID và CLI budget-status, tuổi các hold, thông báo lỗi và khóa admission. | Chưa có bảng lỗi/rate/duration theo provider, cảnh báo vận hành trực hay diễn tập khôi phục. |
| 24. PR strategy | Tách account/chat, native, PKCE, budget/report và bổ sung kiểm soát sau đối chiếu. | Các PR phụ thuộc nhau; không phát hành riêng một bề mặt native thiếu gateway. |
| 25. Quy trình | Đã có baseline, worktree, code review, lint, typecheck, test, browser smoke, build, audit và rollback. | Tình trạng CI cụ thể nằm trong checks của từng PR. |
| 26. Kiểm thử | Mỗi ca A–L được ghi bên dưới. | Phân biệt fixture, simulator, live provider và hardware. |
| 27. Tải và kinh tế | Mô phỏng bốn quy mô, ba kịch bản và ngân sách miễn phí; có script, số liệu query và HTTP riêng. | Chưa kiểm giá vốn thực tế qua hóa đơn, traffic thật, thuế, store fee hay doanh thu. |
| 28. Review | Reviewer độc lập đã rà soát quyền, chi phí, cancellation/retry, UX và đối chiếu lại đặc tả. | Review production cần kết quả live, thiết bị và policy. |
| 29. Rollout | Origin/PKCE phải bật rõ ràng; issuer và ledger giữ quyền quyết định; trial có cap, skill có thể pause. | Cohort trial giới hạn cấp tiền; rollout theo nhóm cho toàn bộ sản phẩm chưa có. |
| 30. CI | iOS simulator, Android build và unit, macOS host; matrix Ubuntu/Windows theo PR. | Chưa có bản store đã ký hay chứng nhận trên thiết bị vật lý. |
| 31. Definition of Done | Đối chiếu P0/P1/P2 bên dưới. | P0 toàn sản phẩm còn mở. |
| 32. NO-GO | Nội bộ dùng fixture có thể chạy; public beta và production bị chặn. | Phải chứng minh live provider, thiết bị, chính sách dữ liệu/store, CI và vận hành. |
| 33. Phản biện sau triển khai | Báo cáo trả lời về đường chat, bước đầu, chi phí, scale, lợi thế, skill, quyết định và ba kịch bản. | Chưa thể khẳng định tăng trưởng hoặc chất lượng thương mại. |
| 34. Báo cáo | Báo cáo tiếng Việt có các phần A–H, số liệu, ảnh và liên kết. | Các bằng chứng chưa chạy được ghi theo phạm vi. |
| 35. Giới hạn | Dùng provider giả cho test và issuer thật ở local; draft PR; không dùng dữ liệu khách hàng. | Mọi tính năng thương mại vẫn chịu các điều kiện trong báo cáo. |
| 36. Thực thi | Có mã chạy được, test và PR; lần đọc lại đã phát hiện và bổ sung quản lý phiên, kiểm soát skill/trial, runtime và số liệu P99. | Hạng mục có thể làm bằng phần mềm nhưng còn thiếu được ghi là chưa triển khai; credential, policy và hardware là các blocker riêng. |

## Nhóm kiểm thử A–L

Mỗi dòng là **một ca trong file gốc**. PASS chỉ áp dụng cho môi trường ở đầu nhóm. PARTIAL có một phần bằng chứng hoặc test thay thế. BLOCKED cần điều kiện ngoài môi trường thử. NOT RUN là chưa chạy, DEFERRED là chức năng chưa bật. Số ca này độc lập với số assertion/test tự động.

### A. New Mobile User

Simulator/Android CI xác minh điểm vào; browser Chrome + email sink, issuer local và provider giả xác minh chat. Đóng/mở tiến trình app và đăng nhập lại trên hardware chưa chạy.

| Ca | Yêu cầu gốc | Kết quả |
|---|---|---|
| A1 | Cài app mới | PARTIAL |
| A2 | Không có Desktop | PASS trong phạm vi ghi rõ |
| A3 | Không có Cloud Agent | PASS trong phạm vi ghi rõ |
| A4 | Đăng ký email | PASS trong phạm vi ghi rõ |
| A5 | Xác thực email | PASS trong phạm vi ghi rõ |
| A6 | Đăng nhập | PASS trong phạm vi ghi rõ |
| A7 | Gửi tin nhắn đầu tiên | PASS trong phạm vi ghi rõ |
| A8 | Nhận streaming response | PASS trong phạm vi ghi rõ |
| A9 | Tạo hội thoại mới | PASS trong phạm vi ghi rõ |
| A10 | Đóng app | NOT RUN |
| A11 | Mở lại app | NOT RUN |
| A12 | Kiểm tra lịch sử | PASS trong phạm vi ghi rõ |
| A13 | Logout | PASS trong phạm vi ghi rõ |
| A14 | Login lại | PARTIAL |

### B. Multi-device

Hai cookie khác nhau của cùng owner có thể đọc lịch sử và thu hồi phiên; workerd kiểm hai user với bearer thật. Cặp hai điện thoại vật lý, thu hồi máy đã ghép và kiểm traffic Desktop local-only chưa được nghiệm thu end-to-end.

| Ca | Yêu cầu gốc | Kết quả |
|---|---|---|
| B1 | Tạo tài khoản trên iPhone | BLOCKED |
| B2 | Đăng nhập cùng tài khoản trên thiết bị khác | PARTIAL |
| B3 | Kiểm tra session | PASS trong phạm vi ghi rõ |
| B4 | Kiểm tra dữ liệu được phép đồng bộ | PASS trong phạm vi ghi rõ |
| B5 | Kiểm tra dữ liệu local-only không bị upload | NOT RUN |
| B6 | Logout khỏi một thiết bị | PASS trong phạm vi ghi rõ |
| B7 | Logout khỏi tất cả thiết bị | PASS trong phạm vi ghi rõ |
| B8 | Thu hồi quyền thiết bị | PARTIAL |

### C. Desktop Offline

Chat độc lập chạy khi không có host. Thông báo desktop_required được kiểm ở gateway và browser. Chuyển một Desktop thật từ online sang offline rồi reconnect chưa có kết quả. Queue chưa bật.

| Ca | Yêu cầu gốc | Kết quả |
|---|---|---|
| C1 | Kết nối Desktop | PARTIAL |
| C2 | Chat bình thường | PASS trong phạm vi ghi rõ |
| C3 | Tắt Desktop | NOT RUN |
| C4 | Tiếp tục chat Mobile | PARTIAL |
| C5 | Yêu cầu task cần Desktop | PASS trong phạm vi ghi rõ |
| C6 | Kiểm tra thông báo đúng | PASS trong phạm vi ghi rõ |
| C7 | Kiểm tra không báo thành công giả | PASS trong phạm vi ghi rõ |
| C8 | Bật Desktop | NOT RUN |
| C9 | Kiểm tra reconnect | NOT RUN |
| C10 | Kiểm tra task queue nếu được hỗ trợ | DEFERRED |

### D. Desktop Existing Users

Smoke desktop trên macOS tạo bot, gửi, chờ, đọc lại bằng fake engine. Ấn bản đã cài của khách, ghép đôi native và dữ liệu của ứng dụng cũ chưa được thử trực tiếp.

| Ca | Yêu cầu gốc | Kết quả |
|---|---|---|
| D1 | Người dùng cũ mở Desktop | NOT RUN |
| D2 | Sử dụng chế độ local hiện có | PARTIAL |
| D3 | Sử dụng tính năng đã tồn tại | PASS trong phạm vi ghi rõ |
| D4 | Kết nối Mobile theo phương thức cũ nếu được duy trì | NOT RUN |
| D5 | Kiểm tra không mất dữ liệu | PARTIAL |
| D6 | Kiểm tra không bị ép dùng Cloud Agent | PASS trong phạm vi ghi rõ |
| D7 | Kiểm tra không có regression nghiêm trọng | PARTIAL |

### E. Provider

Managed/BYOK dùng provider fixture và issuer local. PKCE kiểm state, key có cap và payer theo thread. Hết quota, rate limit và disconnect đã kiểm. API key thật, timeout/model gỡ khỏi catalog thực tế chưa được xác nhận.

| Ca | Yêu cầu gốc | Kết quả |
|---|---|---|
| E1 | Managed AI hoạt động | PARTIAL |
| E2 | API key hợp lệ | PARTIAL |
| E3 | API key không hợp lệ | NOT RUN |
| E4 | Provider timeout | PARTIAL |
| E5 | Provider unavailable | PARTIAL |
| E6 | Model unavailable | NOT RUN |
| E7 | Rate limit | PASS trong phạm vi ghi rõ |
| E8 | Quota exhausted | PASS trong phạm vi ghi rõ |
| E9 | Credential revoked | PARTIAL |
| E10 | Provider switch | PASS trong phạm vi ghi rõ |
| E11 | BYOK usage attribution | PASS trong phạm vi ghi rõ |
| E12 | Fallback permission | PASS trong phạm vi ghi rõ |
| E13 | Không có silent fallback gây phát sinh chi phí hoặc lộ dữ liệu | PASS trong phạm vi ghi rõ |

### F. Cost

Thử cạnh tranh, reserve, cap UTC, abort/stream đứt, retry, context, trial cohort và kill switch. Route text chỉ có một model call; settle dùng usage giả, chưa có đối chiếu hóa đơn live.

| Ca | Yêu cầu gốc | Kết quả |
|---|---|---|
| F1 | User vượt quota | PASS trong phạm vi ghi rõ |
| F2 | Nhiều request đồng thời | PASS trong phạm vi ghi rõ |
| F3 | Request bị timeout | PARTIAL |
| F4 | Streaming bị gián đoạn | PASS trong phạm vi ghi rõ |
| F5 | Duplicate retry | PASS trong phạm vi ghi rõ |
| F6 | Context quá dài | PASS trong phạm vi ghi rõ |
| F7 | Tool loop | PARTIAL |
| F8 | Free abuse | PARTIAL |
| F9 | Budget reservation | PASS trong phạm vi ghi rõ |
| F10 | Actual usage reconciliation | PARTIAL |
| F11 | Global budget exhausted | PASS trong phạm vi ghi rõ |
| F12 | Kill switch hoạt động | PASS trong phạm vi ghi rõ |

### G. Skill

Có text allowlist và kill riêng skill. Chặn runtime document/cloud tại API; không có parser hoặc runtime thực thi hai loại skill này. Không có đường xin approval Desktop từ chat này.

| Ca | Yêu cầu gốc | Kết quả |
|---|---|---|
| G1 | Skill chỉ cần chat | PASS trong phạm vi ghi rõ |
| G2 | Skill cần file upload | PARTIAL |
| G3 | Skill cần Desktop | PASS trong phạm vi ghi rõ |
| G4 | Skill cần Cloud | PARTIAL |
| G5 | Skill thiếu permission | PARTIAL |
| G6 | Skill yêu cầu approval | DEFERRED |
| G7 | Skill runtime unavailable | PASS trong phạm vi ghi rõ |
| G8 | Skill manifest không hợp lệ | PARTIAL |
| G9 | Skill bị tắt bằng feature flag | PASS trong phạm vi ghi rõ |

### H. Security

Đã thử hai owner, mismatch account, OAuth một lần, token bị thu hồi. Quét diff các mẫu secret và kiểm payload session. Chưa làm kiểm chứng log runtime toàn hệ thống, pairing replay hay prompt injection thực nghiệm với model thật. Upload/custom endpoint chưa có.

| Ca | Yêu cầu gốc | Kết quả |
|---|---|---|
| H1 | User A truy cập conversation của User B | PASS trong phạm vi ghi rõ |
| H2 | User A truy cập file của User B | PARTIAL |
| H3 | User A điều khiển Desktop của User B | PARTIAL |
| H4 | Giả mạo user ID | PASS trong phạm vi ghi rõ |
| H5 | Giả mạo device ID | NOT RUN |
| H6 | Replay pairing code | NOT RUN |
| H7 | OAuth state sai | PASS trong phạm vi ghi rõ |
| H8 | Token hết hạn | PARTIAL |
| H9 | Token bị revoke | PASS trong phạm vi ghi rõ |
| H10 | Prompt injection yêu cầu đọc secret | NOT RUN |
| H11 | Prompt injection yêu cầu thực thi command ngoài quyền | NOT RUN |
| H12 | Kiểm tra API key không xuất hiện trong log | PARTIAL |
| H13 | Kiểm tra file upload độc hại | DEFERRED |
| H14 | Kiểm tra SSRF nếu hỗ trợ custom endpoint | DEFERRED |
| H15 | Kiểm tra tenant isolation | PASS trong phạm vi ghi rõ |

### I. Network và Mobile Lifecycle

Có stream lỗi khi mất kết nối fixture, idempotency, đọc lịch sử sau reload. Không thay việc đo handoff mạng di động, RAM, OS background/foreground/kill.

| Ca | Yêu cầu gốc | Kết quả |
|---|---|---|
| I1 | Wi-Fi sang 4G/5G | BLOCKED |
| I2 | Mất mạng giữa streaming | PASS trong phạm vi ghi rõ |
| I3 | Network latency cao | NOT RUN |
| I4 | App background | NOT RUN |
| I5 | App foreground | NOT RUN |
| I6 | Force close | NOT RUN |
| I7 | App restart | NOT RUN |
| I8 | Retry | PASS trong phạm vi ghi rõ |
| I9 | Duplicate event | PARTIAL |
| I10 | Session expiration | PARTIAL |
| I11 | Low-memory condition | NOT RUN |

### J. Localization và Accessibility

Chrome tiếng Việt, 320 px, dark và font 125%; nhãn Anh/Bồ Đào Nha có trong code. CI native kiểm onboarding. Hardware screen reader, bàn phím hệ thống và xoay orientation chưa nghiệm thu.

| Ca | Yêu cầu gốc | Kết quả |
|---|---|---|
| J1 | Tiếng Việt | PASS trong phạm vi ghi rõ |
| J2 | Tiếng Anh | PARTIAL |
| J3 | Các ngôn ngữ hiện có | PARTIAL |
| J4 | Dark mode | PASS trong phạm vi ghi rõ |
| J5 | Light mode | PARTIAL |
| J6 | Font size lớn | PASS trong phạm vi ghi rõ |
| J7 | Screen reader | BLOCKED |
| J8 | Màn hình nhỏ | PASS trong phạm vi ghi rõ |
| J9 | Bàn phím | PARTIAL |
| J10 | Orientation nếu hỗ trợ | NOT RUN |

### K. Billing và Account Lifecycle

Ví sandbox kiểm grant, subscription hết hạn, cancellation/refund. Đã thử thu hồi phiên ở issuer. Luồng K8 chỉ xóa hội thoại trong cơ sở dữ liệu SQLite đang hoạt động của gateway. Xóa tài khoản, dữ liệu Inbox và bản sao lưu nằm ngoài phạm vi này.

| Ca | Yêu cầu gốc | Kết quả |
|---|---|---|
| K1 | Plan entitlement | PASS trong phạm vi ghi rõ |
| K2 | Trial expiration | PARTIAL |
| K3 | Subscription expiration | PASS trong phạm vi ghi rõ |
| K4 | Restore purchases nếu đã tích hợp | BLOCKED |
| K5 | Cancellation | PASS trong phạm vi ghi rõ |
| K6 | Account deletion | BLOCKED |
| K7 | Revocation | PASS trong phạm vi ghi rõ |
| K8 | Data deletion flow | PARTIAL. Trên emulator Android 15 (API 35), fixture tại commit `5db0175e5` có 1 lượt chat. Bấm Hủy vẫn còn 1 lượt. Bấm xác nhận còn 0 lượt và tên hội thoại biến mất khỏi danh sách. Đọc lại SQLite cho thấy giao dịch ví vẫn ở trạng thái `settled`, chi phí 100 microUSD. CI cho thay đổi này đang chờ. |
| K9 | Không truy cập được account đã bị vô hiệu hóa | PARTIAL |

**K6 — Bằng chứng tại `4a9cb7a4a`.** Issuer quản lý danh tính bằng Better Auth trên D1. Client hiện có thao tác thu hồi phiên và thiết bị. Gateway xóa hội thoại theo K8. Chưa có luồng xác nhận hoàn tất việc xóa tài khoản qua issuer, Inbox và ví. [Cấu hình issuer](../../cloudflare/control-plane/src/auth.ts) · [Client tài khoản](../../electron/control-plane-client.mjs) · [Gateway mobile](../../apps/ai-pilot/mobile.mjs)

Các quyết định tối thiểu để triển khai K6 gồm các mục sau.

- Xác định issuer tiếp nhận yêu cầu, cách xác minh lại chủ tài khoản, thời điểm khóa đăng nhập và hành vi khi đăng ký lại cùng email.
- Xác định dữ liệu Inbox thuộc riêng người dùng, nội dung nhóm và tệp chia sẻ mà người khác còn quyền truy cập. Quy định cách xử lý bản sao lưu khi khôi phục. [Schema Inbox](../../cloudflare/control-plane/inbox/migrations)
- Quy định cách xử lý thuê bao đang hoạt động, khoản giữ chưa đối soát, hoàn tiền và tranh chấp. Ghi rõ trường dữ liệu cần giữ, thời hạn và người chịu trách nhiệm. [Sổ cái ví](../../apps/ai-pilot/ledger.mjs)
- Chỉ định bên thu hồi phiên, thiết bị, endpoint và khóa nhà cung cấp. Thống nhất biên nhận theo từng hệ thống, cách thử lại sau lỗi và điều kiện thông báo hoàn tất cho người dùng.

### L. Migration và Rollback

Ledger cũ có token/số dư được mở bằng code mới và cũ; backfill/rollback transaction có test. Chưa kiểm migration mọi native pairing, legacy history và egress toàn Desktop.

| Ca | Yêu cầu gốc | Kết quả |
|---|---|---|
| L1 | Fresh install | PARTIAL |
| L2 | Upgrade từ phiên bản cũ | PARTIAL |
| L3 | Existing database | PASS trong phạm vi ghi rõ |
| L4 | Existing conversation | PARTIAL |
| L5 | Existing Desktop pairing | NOT RUN |
| L6 | Migration failure | PASS trong phạm vi ghi rõ |
| L7 | Rollback | PASS trong phạm vi ghi rõ |
| L8 | Không mất dữ liệu | PARTIAL |
| L9 | Không tạo account trùng | PARTIAL |
| L10 | Không upload dữ liệu ngoài ý muốn | NOT RUN |

**Tổng theo ca trong đặc tả**. 56 PASS trong phạm vi ghi rõ, 40 PARTIAL, 23 NOT RUN, 5 BLOCKED, 4 DEFERRED. Tổng 128 ca.

## Definition of Done ở mục 31

### P0

Kết quả nội bộ từ workerd, gateway, browser, simulator và regression suite; inference, Desktop offline, toàn bộ ngôn ngữ tự nhiên, bảo mật vận hành và phần cứng thật còn thiếu.

| Điều kiện | Kết quả |
|---|---|
| Người dùng có thể đăng ký StartupBot bằng email | PASS trong phạm vi ghi rõ |
| Người dùng có thể đăng nhập mà không cần Desktop | PASS trong phạm vi ghi rõ |
| Người dùng có thể chat mà không cần Cloud Agent | PARTIAL |
| Mobile không bị khóa khi không có máy tính | PASS trong phạm vi ghi rõ |
| Managed AI hoạt động với tài khoản đủ entitlement | PARTIAL |
| API key được bảo vệ | PARTIAL |
| Authentication và authorization được kiểm thử | PASS trong phạm vi ghi rõ |
| Chat streaming hoạt động | PASS trong phạm vi ghi rõ |
| Conversation history hoạt động theo chính sách đã chọn | PASS trong phạm vi ghi rõ |
| Desktop offline không làm hỏng Mobile Chat | PARTIAL |
| Task cần Desktop được nhận diện đúng | PARTIAL |
| Không báo thành công giả cho task chưa thực thi | PARTIAL |
| Existing Desktop functionality không có regression nghiêm trọng | PARTIAL |
| Chi phí API có quota và budget control | PASS trong phạm vi ghi rõ |
| Có global kill switch | PASS trong phạm vi ghi rõ |
| Có rate limiting và abuse prevention phù hợp | PARTIAL |
| Không có lỗi bảo mật nghiêm trọng chưa xử lý trong phạm vi phát hành | PARTIAL |
| Migration được kiểm thử | PASS trong phạm vi ghi rõ |
| Có rollback plan | PASS trong phạm vi ghi rõ |
| Automated test phù hợp đã được chạy | PASS trong phạm vi ghi rõ |
| Smoke test phù hợp đã được thực hiện | PASS trong phạm vi ghi rõ |
| Documentation được cập nhật | PASS trong phạm vi ghi rõ |
| PR có bằng chứng kiểm thử thực tế | PASS trong phạm vi ghi rõ |

### P1

Cần chứng cứ trên thiết bị, provider thật, sự đồng ý thu analytics hoặc chính sách thương mại. OTP, registry và chọn payer có phạm vi hẹp hơn SSO, đồng bộ Desktop và billing store.

| Điều kiện | Kết quả |
|---|---|
| Social login phù hợp | BLOCKED |
| BYOK | PARTIAL |
| OpenRouter connection chính thức nếu được phép | PARTIAL |
| Device management | PARTIAL |
| Mobile-compatible skills | PASS trong phạm vi ghi rõ |
| Capability-based execution | PARTIAL |
| Selective synchronization | PARTIAL |
| Product analytics | NOT RUN |
| Provider management | PARTIAL |
| Subscription entitlement | PARTIAL |
| Mobile-to-Desktop conversion flow | PARTIAL |

### P2

Đã có web chat chung mở bằng HTTPS. Local AI/handoff nâng cao/push cho chat độc lập chưa bật.

Mục Lịch tự động trong app native giải thích rằng Lịch AI của workspace cần kết nối StartupBot Desktop hoặc không gian StartupBot Cloud được cấp quyền. Khả năng hiển thị lời nhắc cá nhân trong Today là luồng riêng. Màn hình này chưa bổ sung scheduler Lịch AI hay thông báo đẩy cho chat độc lập.

| Điều kiện | Kết quả |
|---|---|
| Mobile Local AI nếu đủ khả năng | DEFERRED |
| Cloud Agent nâng cao | DEFERRED |
| Additional provider integrations | DEFERRED |
| Web client nếu phù hợp | PARTIAL |
| Deferred automation nâng cao | DEFERRED |
| Push notification và các tính năng mở rộng | DEFERRED |

## 20 câu hỏi sau triển khai ở mục 33

| # | Kết luận cho founder |
|---|---|
| 1 | Chưa nghiệm thu độc lập trên điện thoại vật lý. Đã chạy được browser mobile với issuer local, iOS simulator và Android CI. |
| 2 | Chat văn bản độc lập với Desktop session. |
| 3 | Chat cần Internet, shared gateway và entitlement/provider hợp lệ. Không cần VM Cloud Agent. |
| 4 | Có bốn chặng trong pilot từ mở mục chat, nhập email, xác nhận OTP đến viết/đồng ý/gửi. Thời gian tới giá trị đầu tiên trên mạng thật chưa đo. |
| 5 | Luồng mới giải quyết người dùng chưa có Desktop. Hai app dùng chung web UI nên trải nghiệm system browser cần nghiệm thu riêng. |
| 6 | Thêm email, inference, ghi SQLite và traffic theo usage. Chưa có hóa đơn production; xem ba kịch bản ở báo cáo F. |
| 7 | Một bề mặt chat trong gateway hiện có và hai điểm vào native. Cần vận hành issuer, email, TLS, volume, backup và provider. |
| 8 | Chi phí xây dựng thêm giảm nhờ dùng chung UI/issuer/ledger. Thêm orchestration đa vùng, VM mỗi user hoặc engine kép lúc này sẽ tăng vận hành. |
| 9 | 100.000 MAU ở 30 request/tháng tương đương trung bình 1,16 request/s. Phải đo peak, đồng thời, RTT, write throughput, restore và cap. |
| 10 | 1 triệu MAU có thể gây nghẽn issuer/OTP, duration stream, writer SQLite và storage. Chưa có capacity chứng nhận. |
| 11 | Chưa chứng minh lợi thế cạnh tranh với chatbot khác. Giả thuyết là từ bản nháp sang workflow máy tính có phân quyền. |
| 12 | Đo từ gợi ý ghép nối tới pairing thực và workflow có kết quả. Chưa có số chuyển đổi. |
| 13 | Hai ứng viên có thể thử ngay là lập chiến dịch và soạn thư tiếp cận. Chưa có dữ liệu retention/giá trị để xếp hạng. |
| 14 | Hoãn private VM, Local AI đại trà, tự động MISA, queue không có approval, file nhạy cảm và thêm nhiều provider chưa được cấp phép. |
| 15 | Ưu tiên policy runtime theo capability, luồng session/xóa dữ liệu, quản trị quota và xử lý stream khi background trước khi mở rộng. |
| 16 | Rủi ro còn lại gồm chiếm email, transcript/backup, OTP egress chung, supply chain, cost sau timeout, billing/store và duty xử lý nội dung AI. |
| 17 | Đang chờ credential staging, ngân sách provider, thiết bị vật lý và quyền đối tác cho ChatGPT; không phụ thuộc các quyền này để chạy fixture. |
| 18 | GO cho người kiểm thử nội bộ với dữ liệu giả và môi trường cô lập. Bản phát hành cho người dùng nội bộ trên điện thoại thật chưa được ký/nghiệm thu. |
| 19 | NO-GO public beta do live provider, hardware, policy xóa dữ liệu, OTP/load và các điều kiện store. |
| 20 | NO-GO production cho tới khi xong các cổng beta cùng đối soát, restore, monitoring và phê duyệt. |

## Những quyết định vẫn thuộc đội kỹ thuật

- Thiết kế refresh/reauth, xóa/export account theo từng kho, định danh task và receipt qua runtime, kiểm shared issuer, rate limiting và privacy regression ở Desktop local-only.
- Cho analytics tối thiểu, xác định cohort theo ngày, lấy tài khoản đồng ý làm mẫu số, một event duy nhất cho first response hoàn tất; tính D1/D7/D30 theo lần quay lại và tỷ lệ ghép đôi thành công theo số user đã nhận lời mời. Chưa có pipeline thu thập hoặc dữ liệu growth thật.
- Phân loại các lỗi vận hành theo nhóm mã chuẩn và request ID. Giữ lý do block/approve, xác nhận provider cost, cache/reasoning nếu provider trả về và duration với thiết kế redaction; chưa có đủ toàn bộ metric. Trước launch phải thử sự cố/quá tải/restore và quy trình tiếp nhận báo cáo nội dung ngay trong app.
- Kiểm thử handoff trên máy thật, store restore và yêu cầu xóa tài khoản xuyên hệ sinh thái sau khi có chính sách và quyền phục vụ người dùng. Những hạng mục này chưa được tính hoàn thành.
