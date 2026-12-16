# Dịch vụ tài khoản Paddle Live

Chỉ chạy sau khi có quyền triển khai. Hai lệnh bên dưới không phải bằng chứng cho phép bán. Cần bản tích hợp có sổ khôi phục độc lập, giới hạn vốn Live, máy chủ tài khoản Live, giá Paddle đã duyệt và chức năng làm mới danh sách mô hình. Bản thiếu một trong các thành phần này không được phục vụ khách. Không dùng lệnh Sandbox để mở sổ Live.

## Chuẩn bị

1. Dùng Node 24.2 trở lên trên máy POSIX với một tiến trình. Tách hoàn toàn tài khoản thử, cơ sở dữ liệu, bí mật, workspace và tiền trả trước. Dùng hướng dẫn [khôi phục ngoại tuyến](RECOVERY.md) để chuẩn bị AI_AUTHORITY, AI_EXPORT và AI_RECOVERY_DIR. Chỉ tạo sổ trống cho lần đầu. Không ghi đè sổ hiện có.
2. Đặt PADDLE_ENVIRONMENT bằng live và STARTUPBOT_LIVE_ORIGIN bằng đúng địa chỉ HTTPS gốc đã duyệt, ví dụ https://billing.example.org. Chỉ định AI_CONFIG bên ngoài Git. Cấp PADDLE_API_KEY, PADDLE_WEBHOOK_SECRET, OPENROUTER_MANAGEMENT_KEY và STARTUPBOT_AI_ENCRYPTION_KEY qua kho bí mật. Khóa mã hóa là 32 byte ngẫu nhiên dạng base64, giữ nguyên và sao lưu độc lập.
3. Cấu hình environment bằng live, origin khớp biến môi trường, accounts là địa chỉ HTTPS của dịch vụ định danh riêng. Dùng admin là mã tài khoản bất biến đã xác minh. Đặt liveAccess bằng listed cùng danh sách owners chứa các mã được phép, không gồm admin. Chỉ sau nghiệm thu và phê duyệt mở bán mới chuyển sang verified và bỏ trường owners. Chuyển về listed không đóng quyền quản lý của người đã có hợp đồng.
4. Cấu hình clientToken, notification và ánh xạ product, price của từng gói starter, plus, pro, super, ultra, max bằng dữ liệu Live theo [quy tắc nâng cấp](OPERATIONS.md#sáu-gói-tính-theo-80-giá-tháng). Dùng đường dẫn thanh toán mặc định /checkout và đích thông báo /webhooks/paddle. Thiết lập workspace, guardrail, danh sách managedModels nếu giới hạn mô hình và liveFunding gồm workspace, ceilingMicros, reserveMicros theo vốn được duyệt. Đơn vị là phần triệu USD. Không đưa dữ liệu acceptance, khai báo trả trước Sandbox, email mời hoặc PAYOS_MODE vào cấu hình này.
5. Xác nhận thông tin người bán, điều khoản, quyền riêng tư, hoàn tiền, hỗ trợ, điều kiện nhà cung cấp và quyền phân phối. Bảo vệ nơi lưu dữ liệu và đường quản trị. Chỉ chuyển tiếp các tuyến đã duyệt qua HTTPS, giới hạn số lần gửi mã và giữ nguyên nội dung webhook. Không ghi thông tin phiên, mã xác thực hay URL thanh toán vào log.

## Kiểm tra và vận hành

- Từ thư mục này khi dịch vụ dừng, chạy `node live-runtime.mjs check-live`. Lệnh mở và đóng sổ, có thể ghi mức vốn, dấu mốc và dữ liệu vận hành. Không mở cổng, không tạo giao dịch hoặc gửi yêu cầu suy luận. Kiểm tra thành công vẫn trả commercialGo bằng false.
- Khi được phép chạy dịch vụ, dùng `node live-runtime.mjs serve-live`. Chỉ nghe trên 127.0.0.1 ở AI_COMMERCIAL_PORT, mặc định 8719. Khởi động không bật lại các quyền chi tiền. Trên sổ cũ, các quyền đã cấp, lệnh nền và đối soát có thể chạy ngay. Kiểm tra trạng thái trước khi khởi động.
- Nếu kiểm tra Paddle ban đầu thất bại, không mở cổng. Giữ sự kiện chờ gửi lại và đối soát sau khi sửa cấu hình. Nếu riêng nhà cung cấp AI hoặc vốn không đạt, ngừng bán để duy trì quản lý thuê bao, nhận webhook và hủy. Sau khi khắc phục phải kiểm tra lại trước khi cho phép nhận đơn.
- Mặc định chỉ phục vụ web. Không chuyển tiếp cổng quản trị công khai.
- Khi quay lui, ngừng nhận đơn, cấp khóa và suy luận. Dùng SIGTERM và đợi tiến trình thoát, kiểm tra recovery-status bằng công cụ ngoại tuyến. Giữ sổ và kho độc lập. Nếu mất tiến trình giữa lúc ghi, xử lý theo quy trình khôi phục, không khởi tạo sổ thay thế.

## Cổng tài khoản cho iOS và Android

1. Dùng một tên miền HTTPS riêng, khác cả địa chỉ thanh toán và định danh. Ví dụ đặt `mobileOrigin` trong AI_CONFIG và `STARTUPBOT_LIVE_MOBILE_ORIGIN` cùng bằng `https://mobile.example.org`, không kèm dấu gạch cuối. Cổng `AI_LIVE_MOBILE_PORT` mặc định là 8720. Chọn cổng khác cổng web. Số 0 dành cho kiểm thử trên máy. Để tắt, bỏ cả ba mục cấu hình.
2. Giữ cùng phiên bản mã nguồn và các phụ thuộc của ứng dụng, gồm bộ dịch ngôn ngữ, `src/locales`, `shared`, `electron` và mô-đun giao diện hộp thư của control-plane. Chạy `check-live` khi dịch vụ đã dừng để kiểm tra cấu hình và khởi tạo thử. Lệnh này không kiểm tra cổng trống, DNS hoặc chứng chỉ HTTPS.
3. Chạy `serve-live` sau khi được phép. Đối chiếu giá trị `port` và `mobilePort` mà dịch vụ in ra với cấu hình máy chủ HTTPS. Chỉ chuyển tiếp miền di động tới cổng di động trên 127.0.0.1. Giữ nguyên Origin và Authorization, tắt lưu đệm cho luồng sự kiện, giới hạn tần suất gửi mã và tắt ghi nội dung yêu cầu. Nếu một cổng bận thì cả hai dừng. Khi đổi cấu hình, kiểm tra trạng thái sổ trước khi chạy lại.
4. Từ thiết bị thử, xác nhận đúng tên miền qua `/.well-known/openmausbot/environment`. Đăng nhập bằng tài khoản đã mua trên web. Vào phần mức sử dụng trong cài đặt để xem hạn mức, chọn mô hình và thử chat. Kiểm tra cùng kỳ và số dư trên web. Thử đăng xuất trên một thiết bị rồi kiểm tra thiết bị còn lại. Phiên di động chỉ tồn tại trong bộ nhớ của tiến trình. Sau khi khởi động lại, khách đăng nhập lại để mở cùng kỳ đã mua.
5. Khi dừng, đợi hai cổng ngừng nhận kết nối, các yêu cầu đang chạy hoàn tất và sổ được đóng. Tránh buộc tắt giữa lúc quyết toán. Nếu mất máy chủ, làm theo [quy trình khôi phục](RECOVERY.md).

Cổng này chỉ phục vụ tài khoản, thông báo kết nối, mức sử dụng và tác vụ theo gói. Danh sách máy và nhóm từ cổng này trống. Máy tính đã ghép có kết nối riêng. Không có lệnh thanh toán, ví thử, chọn nhà cung cấp cá nhân, lịch tự động hoặc chuyển tác vụ cho máy tính qua cổng này. Không quảng cáo những tính năng đó như đã nghiệm thu với gói Live.

Chưa duyệt phân phối qua cửa hàng. [Google Play](https://support.google.com/googleplay/android-developer/answer/10281818?hl=en) cho phép ứng dụng chỉ dùng nội dung đã mua nếu không bán trong ứng dụng. [Apple, mục 3.1.3](https://developer.apple.com/app-store/review/guidelines/) có yêu cầu riêng cho dịch vụ đa nền tảng và một số ứng dụng đồng hành. Cần xác nhận cách phân loại và nghĩa vụ mua trong ứng dụng trước khi phát hành iOS. Không mặc định StartupBot thuộc ngoại lệ.
