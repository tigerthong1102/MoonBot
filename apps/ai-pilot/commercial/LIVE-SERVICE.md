# Dịch vụ tài khoản Paddle Live

Chỉ chạy sau khi có quyền triển khai. Hai lệnh bên dưới không phải bằng chứng cho phép bán. Cần bản tích hợp có sổ khôi phục độc lập, giới hạn vốn Live, máy chủ tài khoản Live, giá Paddle đã duyệt và chức năng làm mới danh sách mô hình. Bản thiếu một trong các thành phần này không được phục vụ khách. Không dùng lệnh Sandbox để mở sổ Live.

## Chuẩn bị

1. Dùng Node 24.2 trở lên trên máy POSIX với một tiến trình. Tách hoàn toàn tài khoản thử, cơ sở dữ liệu, bí mật, workspace và tiền trả trước. Dùng hướng dẫn [khôi phục ngoại tuyến](RECOVERY.md) để chuẩn bị AI_AUTHORITY, AI_EXPORT và AI_RECOVERY_DIR. Chỉ tạo sổ trống cho lần đầu. Không ghi đè sổ hiện có.
2. Đặt PADDLE_ENVIRONMENT bằng live và STARTUPBOT_LIVE_ORIGIN bằng đúng địa chỉ HTTPS gốc đã duyệt, ví dụ https://billing.example.org. Chỉ định AI_CONFIG bên ngoài Git. Cấp PADDLE_API_KEY, PADDLE_WEBHOOK_SECRET, OPENROUTER_MANAGEMENT_KEY và STARTUPBOT_AI_ENCRYPTION_KEY qua kho bí mật. Khóa mã hóa là 32 byte ngẫu nhiên dạng base64, giữ nguyên và sao lưu độc lập.
3. Cấu hình environment bằng live, origin khớp biến môi trường, accounts là địa chỉ HTTPS của dịch vụ định danh riêng. Dùng admin là mã tài khoản bất biến đã xác minh. Đặt liveAccess bằng listed cùng danh sách owners chứa các mã được phép, không gồm admin. Chỉ sau nghiệm thu và phê duyệt mở bán mới chuyển sang verified và bỏ trường owners. Chuyển về listed không đóng quyền quản lý của người đã có hợp đồng.
4. Cấu hình clientToken, notification và ánh xạ product, price của từng gói plus, super, ultra bằng dữ liệu Live. Dùng đường dẫn thanh toán mặc định /checkout và đích thông báo /webhooks/paddle. Thiết lập workspace, guardrail, danh sách managedModels nếu giới hạn mô hình và liveFunding gồm workspace, ceilingMicros, reserveMicros theo vốn được duyệt. Đơn vị là phần triệu USD. Không đưa dữ liệu acceptance, khai báo trả trước Sandbox, email mời hoặc PAYOS_MODE vào cấu hình này.
5. Xác nhận thông tin người bán, điều khoản, quyền riêng tư, hoàn tiền, hỗ trợ, điều kiện nhà cung cấp và quyền phân phối. Bảo vệ nơi lưu dữ liệu và đường quản trị. Chỉ chuyển tiếp các tuyến đã duyệt qua HTTPS, giới hạn số lần gửi mã và giữ nguyên nội dung webhook. Không ghi thông tin phiên, mã xác thực hay URL thanh toán vào log.

## Kiểm tra và vận hành

- Từ thư mục này khi dịch vụ dừng, chạy `node live-runtime.mjs check-live`. Lệnh mở và đóng sổ, có thể ghi mức vốn, dấu mốc và dữ liệu vận hành. Không mở cổng, không tạo giao dịch hoặc gửi yêu cầu suy luận. Kiểm tra thành công vẫn trả commercialGo bằng false.
- Khi được phép chạy dịch vụ, dùng `node live-runtime.mjs serve-live`. Chỉ nghe trên 127.0.0.1 ở AI_COMMERCIAL_PORT, mặc định 8719. Khởi động không bật lại các quyền chi tiền. Trên sổ cũ, các quyền đã cấp, lệnh nền và đối soát có thể chạy ngay. Kiểm tra trạng thái trước khi khởi động.
- Nếu kiểm tra Paddle ban đầu thất bại, không mở cổng. Giữ sự kiện chờ gửi lại và đối soát sau khi sửa cấu hình. Nếu riêng nhà cung cấp AI hoặc vốn không đạt, ngừng bán để duy trì quản lý thuê bao, nhận webhook và hủy. Sau khi khắc phục phải kiểm tra lại trước khi cho phép nhận đơn.
- Luồng di động cần gắn riêng cùng dịch vụ định danh. Lệnh trên chỉ mở tài khoản web. Không chuyển tiếp cổng quản trị công khai.
- Khi quay lui, ngừng nhận đơn, cấp khóa và suy luận. Dùng SIGTERM và đợi tiến trình thoát, kiểm tra recovery-status bằng công cụ ngoại tuyến. Giữ sổ và kho độc lập. Nếu mất tiến trình giữa lúc ghi, xử lý theo quy trình khôi phục, không khởi tạo sổ thay thế.
