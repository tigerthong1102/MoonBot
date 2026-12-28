# Tài liệu trong bộ nhớ trên thiết bị

Vào **Cài đặt → AI Twin → Bộ nhớ**. Trên iOS và Android, mở AI Twin trên điện thoại và xác thực để truy cập. Chọn nơi lưu. Nhập hoặc dán trực tiếp vào ô ghi chú, rồi chọn **Lưu**. Khi đính kèm tệp, ứng dụng tự lưu những tệp đọc được. Trên web và desktop, nếu một tệp lỗi, **Thử lại** chỉ xử lý các tệp chưa lưu. Nguồn được lưu ngay cả khi chưa lưu tên và cách viết của Twin.

| Nơi lưu | Khi nào ứng dụng dùng nguồn |
| --- | --- |
| AI Twin | Soạn bản nháp riêng trên web, desktop và điện thoại. Khi tra cứu ngoại tuyến trên điện thoại, Twin ưu tiên câu trả lời đã duyệt và có thể hiển thị đoạn tài liệu khớp với câu hỏi. |
| Ken CEO | Cuộc trò chuyện riêng với Ken. |
| Cá nhân | Trò chuyện riêng với các bot, bao gồm Ken. |

Trên điện thoại, mở mục soạn nháp trực tuyến trong bộ nhớ AI Twin, nhập câu hỏi thử rồi xem lại các đoạn trích. Chỉ khi xác nhận tạo một bản nháp, ứng dụng mới gửi câu hỏi và những đoạn đã xem tới AI. Tính năng này cần tài khoản có quyền dùng dịch vụ AI trên di động và dùng số dư AI của tài khoản. Bản nháp thử không được lưu vào lịch sử trò chuyện.

Chọn **Skill** nếu tệp chứa giọng văn hoặc quy trình muốn AI làm theo. Ứng dụng tự nhận diện `SKILL.md`. Tên nguồn, ghi chú và Skill có thể đi kèm mỗi lượt hỏi trong phạm vi tương ứng kể cả khi không trùng từ khoá. Xoá nguồn để ngừng sử dụng. Tài liệu thông thường được tra theo từ khoá. Với nguồn dài, đặt hướng dẫn quan trọng ở đầu. Không thực thi mã, cài tiện ích hay cấp quyền từ tệp.

Ứng dụng lưu nội dung đã trích xuất. Hãy giữ tệp gốc nếu cần trang, hình ảnh, công thức hoặc định dạng. Giới hạn mỗi nguồn là 512 KiB văn bản UTF-8. Trên điện thoại, chọn TXT, MD hoặc DOCX tối đa 4 MiB. Trên web và desktop còn có thể đọc PDF có chữ, bảng tính và một số định dạng khác. Trình đọc có thể từ chối tệp lỗi, tệp chứa nội dung nhạy cảm hoặc vượt giới hạn phân tích.

## Đổi thiết bị

1. Mở từng nguồn và chọn **Xuất**. Giữ tệp `.sbmemory.json` ở nơi riêng tư. Ai có tệp cũng có thể đọc nội dung.
2. Trên máy mới, chọn cùng mục AI Twin, Ken CEO hoặc Cá nhân rồi chọn tệp đã xuất.
3. Mở nguồn để kiểm tra trước khi xoá dữ liệu trên máy cũ. Thay đổi và xoá nguồn chỉ áp dụng tại nơi thực hiện.

Đăng xuất trên web, xoá dữ liệu trang web, mất thiết bị hoặc gỡ ứng dụng có thể làm mất dữ liệu. Hãy xuất trước. Bản sao lưu hội thoại và bản xuất bài học không chứa các nguồn này. Khi xoá hồ sơ Twin, các nguồn của Twin trên máy cũng bị xoá. Nguồn Ken và Cá nhân được giữ lại. Nếu việc xoá bị gián đoạn, ứng dụng ngừng tra cứu các nguồn Twin đó. Trong mục Bộ nhớ, xuất những nguồn muốn giữ rồi xác nhận xoá nốt. Trình duyệt, hồ sơ ứng dụng và thiết bị khác nhau có kho riêng. Cùng tài khoản không tự chuyển tệp.

## Quyền riêng tư và chi phí

Nguồn nằm trong IndexedDB của trình duyệt hoặc ứng dụng desktop, hoặc SQLite theo tài khoản trên điện thoại. Ứng dụng không tải thư viện lên dịch vụ lưu trữ. Đây là tra cứu khi cần dùng. Không có bước huấn luyện lại mô hình.

Khi dùng AI trực tuyến, tối đa 4.800 byte văn bản nguồn mỗi lượt có thể đi cùng yêu cầu qua dịch vụ xử lý tới nhà cung cấp AI đã chọn. Tên nguồn và hướng dẫn kèm theo cũng chiếm token. Nhà cung cấp có thể tính phí và lưu đầu vào theo chính sách của họ. Câu trả lời có thể trích lại nội dung đã dùng. Xoá nguồn ngăn lần tra cứu sau, không thu hồi yêu cầu đã gửi, lịch sử trả lời hoặc bản đã xuất.

Phần lấy ngữ cảnh này dành cho lượt trò chuyện trực tiếp. Luồng tự động, nhóm, tìm kiếm ngoài, chuyển việc sang desktop và luồng báo giá riêng bằng khoá cá nhân trên điện thoại không tự lấy nguồn. Hướng dẫn và tài liệu trong bộ nhớ không làm thay đổi quyền của bot. Trên web, tắt chia sẻ ghi chú hoặc thông tin cá nhân sẽ dừng đính kèm nguồn. Khi bot trên desktop tắt bộ nhớ hoặc tự động tra cứu, lượt chat với bot cũng không lấy nguồn.

## Cấu hình cho chủ sản phẩm

Free có tối đa **2 GB** (2.000.000.000 byte) văn bản đã lưu cho mỗi kho người dùng trên thiết bị. Cả ba mục dùng chung hạn mức. Đây là trần sử dụng, không đặt trước chỗ trên ổ đĩa. Tệp chỉ mục và dữ liệu phụ chiếm thêm dung lượng. Thiết bị hoặc trình duyệt có thể hết chỗ sớm hơn.

- [shared/account-memory.ts](../shared/account-memory.ts) chứa `memoryPlans` và `memoryEntitlements`. Các mức thử nghiệm theo MB thập phân là Free 2.000, AI 5.000, AI Plus 10.000, Pro 20.000. Mức cơ bản cao nhất còn hạn được áp dụng. Gói `storage` cộng thêm số MB đã cấp. `until` là thời gian hết hạn theo mili giây Unix. Khi giảm hạn mức, giữ nguyên dữ liệu và chặn việc thêm nguồn vượt trần.
- Cloud có hạn mức riêng. Cờ `cloudEnabled` mặc định tắt. Ngay cả khi có quyền `cloud`, dung lượng từ xa vẫn bằng 0 khi cờ tắt. Mức mẫu của quyền này khi bật là 50.000 MB và có thể thay đổi theo từng gói. Không có nút bán hàng, thu tiền, kho từ xa hay tác vụ đồng bộ đang chạy.
- Hai ứng dụng di động hiện dùng mức Free trong [DeviceMemory.swift](../ios/Sources/CompanionCore/DeviceMemory.swift) và [DeviceSource.kt](../android/core/src/main/kotlin/com/openmausbot/companion/core/DeviceSource.kt). Khi đổi mức Free, cập nhật các hằng số và nhãn dung lượng trên điện thoại cùng lúc.
- Trước khi bán, kết nối quyền đã xác minh từ dịch vụ thanh toán cho từng nền tảng. Với Cloud, bổ sung kho dữ liệu, kiểm soát quyền và hạn mức trên máy chủ, quy trình xoá, xử lý xung đột và lựa chọn đồng bộ của người dùng. Chỉ đổi cờ chưa đủ để vận hành dịch vụ.
