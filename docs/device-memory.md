# Tài liệu trong bộ nhớ trên thiết bị

Vào **Cài đặt → AI Twin → Bộ nhớ**. Trên iOS và Android, đăng nhập vào StartupBot rồi mở AI Twin. Ứng dụng không yêu cầu Face ID hoặc mã PIN riêng khi vào mục này. Người cầm điện thoại đã mở khóa có thể xem nội dung nếu tài khoản vẫn đăng nhập. Chọn nơi lưu. Nhập hoặc dán trực tiếp vào ô ghi chú, rồi chọn **Lưu**. Khi đính kèm tệp, ứng dụng tự lưu những tệp đọc được. Trên web và desktop, nếu một tệp lỗi, **Thử lại** chỉ xử lý các tệp chưa lưu. Nguồn được lưu ngay cả khi chưa lưu tên và cách viết của Twin.

| Nơi lưu | Khi nào ứng dụng dùng nguồn |
| --- | --- |
| AI Twin | Soạn bản nháp riêng trên web, desktop và điện thoại. Khi tra cứu ngoại tuyến trên điện thoại, Twin ưu tiên câu trả lời đã duyệt và có thể hiển thị đoạn tài liệu khớp với câu hỏi. |
| Ken CEO | Cuộc trò chuyện riêng với Ken. |
| Cá nhân | Trò chuyện riêng với các bot, bao gồm Ken. |

Trên điện thoại, mở mục soạn nháp trực tuyến trong bộ nhớ AI Twin, nhập câu hỏi thử rồi xem lại các đoạn trích. Chỉ khi xác nhận tạo một bản nháp, ứng dụng mới gửi câu hỏi và những đoạn đã xem tới AI. Tính năng này cần tài khoản có quyền dùng dịch vụ AI trên di động và dùng số dư AI của tài khoản. Bản nháp thử không được lưu vào lịch sử trò chuyện.

Chọn **Skill** nếu tệp chứa giọng văn hoặc quy trình muốn AI làm theo. Ứng dụng tự nhận diện `SKILL.md`. Tên nguồn, ghi chú và Skill có thể đi kèm mỗi lượt hỏi trong phạm vi tương ứng kể cả khi không trùng từ khoá. Xoá nguồn để ngừng sử dụng. Tài liệu thông thường được tra theo từ khoá. Với nguồn dài, đặt hướng dẫn quan trọng ở đầu. Không thực thi mã, cài tiện ích hay cấp quyền từ tệp.

Ứng dụng lưu nội dung đã trích xuất. Hãy giữ tệp gốc nếu cần trang, hình ảnh, công thức hoặc định dạng. Giới hạn mỗi nguồn là 512 KiB văn bản UTF-8. Trên điện thoại, chọn TXT, MD hoặc DOCX tối đa 4 MiB. Trên web và desktop còn có thể đọc PDF có chữ, bảng tính và một số định dạng khác. Trình đọc có thể từ chối tệp lỗi, tệp chứa nội dung nhạy cảm hoặc vượt giới hạn phân tích.

## Đổi thiết bị

1. Chọn AI Twin, Ken CEO hoặc Cá nhân. Khi có từ 2 đến 128 nguồn với tổng văn bản tối đa 1 MiB, chọn **Xuất bộ nhớ** kèm số nguồn để lấy cả mục. Với kho lớn hơn hoặc nếu chỉ muốn chuyển một nguồn, chọn **Xuất** cạnh nguồn đó.
2. Chuyển tệp `.sbmemory.json` bằng AirDrop, USB hoặc nơi lưu mà bạn chọn. Ai có tệp cũng có thể đọc nội dung. Trên máy mới, chọn đúng mục rồi đính kèm tệp. Không cần bật Skill khi nhập lại.
3. Ứng dụng giữ lại những nguồn đã có, bỏ qua nội dung trùng cùng loại khi nhập gói và từ chối cả gói nếu một mục không hợp lệ. Mở nguồn kiểm tra trước khi xoá dữ liệu trên máy cũ. Việc xoá không lan sang máy khác.

Gói chứa tên, loại, nơi lưu và văn bản của nguồn. Gói không chứa tài khoản, hội thoại, hồ sơ, bản nháp hoặc bài học. Bản xuất bài học `startupbot-twin.json` có định dạng riêng. Bộ nhớ không nhận bản xuất này làm tài liệu. Mỗi gói tối đa 4 MiB sau khi mã hoá JSON.

Đăng xuất trên web, xoá dữ liệu trang web, mất thiết bị hoặc gỡ ứng dụng có thể làm mất dữ liệu. Hãy xuất trước. Bản sao lưu hội thoại và bản xuất bài học không chứa các nguồn này. Khi xoá hồ sơ Twin, các nguồn của Twin trên máy cũng bị xoá. Nguồn Ken và Cá nhân được giữ lại. Nếu việc xoá bị gián đoạn, ứng dụng ngừng tra cứu các nguồn Twin đó. Trong mục Bộ nhớ, xuất những nguồn muốn giữ rồi xác nhận xoá nốt. Trình duyệt, hồ sơ ứng dụng và thiết bị khác nhau có kho riêng. Cùng tài khoản không tự chuyển tệp.

## Quyền riêng tư và chi phí

Trên desktop, hồ sơ AI Twin và các bài học đã duyệt thuộc không gian làm việc. Người dùng khác mở cùng không gian làm việc trên máy có thể thấy chúng, kể cả khi đã đổi tài khoản cá nhân. Tài liệu đính kèm được tách theo tài khoản và không gian làm việc. Nếu dùng chung máy, hãy dùng không gian làm việc riêng cho nội dung cá nhân.

Tệp `.sbmemory.json` chuyển một hoặc nhiều nguồn, không chuyển hồ sơ, bài học hay quyền truy cập. Nếu hồ sơ thay đổi trong cửa sổ khác và ứng dụng báo xung đột khi xoá, hãy tải lại để xem phiên bản mới trước khi quyết định xoá. Nếu ứng dụng chưa xác nhận được kết quả xoá, nguồn vẫn bị khoá cho đến khi bạn xử lý trong mục Bộ nhớ.

Nguồn nằm trong IndexedDB của trình duyệt hoặc ứng dụng desktop, hoặc SQLite theo tài khoản trên điện thoại. Ứng dụng không tải thư viện lên dịch vụ lưu trữ. Đây là tra cứu khi cần dùng. Không có bước huấn luyện lại mô hình.

Khi dùng AI trực tuyến, tối đa 4.800 byte văn bản nguồn mỗi lượt có thể đi cùng yêu cầu qua dịch vụ xử lý tới nhà cung cấp AI đã chọn. Tên nguồn và hướng dẫn kèm theo cũng chiếm token. Nhà cung cấp có thể tính phí và lưu đầu vào theo chính sách của họ. Câu trả lời có thể trích lại nội dung đã dùng. Xoá nguồn ngăn lần tra cứu sau, không thu hồi yêu cầu đã gửi, lịch sử trả lời hoặc bản đã xuất.

Phần lấy ngữ cảnh này dành cho lượt trò chuyện trực tiếp. Luồng tự động, nhóm, tìm kiếm ngoài, chuyển việc sang desktop và luồng báo giá riêng bằng khoá cá nhân trên điện thoại không tự lấy nguồn. Hướng dẫn và tài liệu trong bộ nhớ không làm thay đổi quyền của bot. Trên web, tắt chia sẻ ghi chú hoặc thông tin cá nhân sẽ dừng đính kèm nguồn. Khi bot trên desktop tắt bộ nhớ hoặc tự động tra cứu, lượt chat với bot cũng không lấy nguồn.

## Cấu hình cho chủ sản phẩm

Free có tối đa **2 GB** (2.000.000.000 byte) văn bản đã lưu cho mỗi kho người dùng trên thiết bị. Cả ba mục dùng chung hạn mức. Đây là trần sử dụng, không đặt trước chỗ trên ổ đĩa. Tệp chỉ mục và dữ liệu phụ chiếm thêm dung lượng. Thiết bị hoặc trình duyệt có thể hết chỗ sớm hơn.

- [shared/account-memory.ts](../shared/account-memory.ts) chứa `memoryPlans` và `memoryEntitlements`. Các mức thử nghiệm theo MB thập phân là Free 2.000, AI 5.000, AI Plus 10.000, Pro 20.000. Mức cơ bản cao nhất còn hạn được áp dụng. Gói `storage` cộng thêm số MB đã cấp. `until` là thời gian hết hạn theo mili giây Unix. Khi giảm hạn mức, giữ nguyên dữ liệu và chặn việc thêm nguồn vượt trần.
- Cloud có hạn mức riêng. Cờ `cloudEnabled` mặc định tắt. Ngay cả khi có quyền `cloud`, dung lượng từ xa vẫn bằng 0 khi cờ tắt. Mức mẫu của quyền này khi bật là 50.000 MB và có thể thay đổi theo từng gói. Không có nút bán hàng, thu tiền, kho từ xa hay tác vụ đồng bộ đang chạy.
- Hai ứng dụng di động hiện dùng mức Free trong [DeviceMemory.swift](../ios/Sources/CompanionCore/DeviceMemory.swift) và [DeviceSource.kt](../android/core/src/main/kotlin/com/openmausbot/companion/core/DeviceSource.kt). Khi đổi mức Free, cập nhật các hằng số và nhãn dung lượng trên điện thoại cùng lúc.
- [Bộ xử lý đồng bộ Cloud](../server/memory-cloud.ts) hiện chỉ chạy trong kiểm thử với SQLite. Khi triển khai, dịch vụ tài khoản phải cung cấp danh tính đã xác minh, lựa chọn tham gia và quyền còn hạn từ gói mua hoặc quà tặng. Mỗi mục có phiên bản riêng, dùng chung hạn mức tài khoản. Thay đổi cũ bị từ chối. Máy nhận lấy các thay đổi kể cả dấu xoá, giải quyết khác biệt rồi mới đẩy tiếp. Khi xóa cả kho, mã phiên của kho cũng bị xóa. Máy phải đọc lại mã phiên trước khi gửi. Nếu mã đã đổi, bỏ hàng đợi cũ và chỉ gửi lại dữ liệu khi người dùng chọn.
- Trước khi bán, cần nối dịch vụ cấp quyền và lưu trữ thực tế, cơ chế xoá tài khoản và dọn dấu xoá, giao diện bật tắt và trình đồng bộ trên từng ứng dụng. Chỉ đổi cờ chưa đủ để vận hành dịch vụ.
