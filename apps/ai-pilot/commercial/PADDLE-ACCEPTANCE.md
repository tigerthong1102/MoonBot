# Nghiệm thu một khoản thu 1 USD

Chỉ dùng trước khi mở bán, trên tài khoản đã được duyệt và chưa phục vụ khách khác. Khoản thu thật có thể ảnh hưởng đến báo cáo. Ưu tiên [Sandbox](https://www.paddle.com/help/start/set-up-paddle/how-do-i-test-my-checkout-integration) để diễn tập. Chỉ chủ tài khoản thực hiện thanh toán sau khi xác nhận sản phẩm, điều khoản và tổng tiền. Không dùng tài khoản khách hàng.

## Trước khi mở trang

- Dùng Node 24.2 trở lên và cấu hình Live riêng theo [hướng dẫn vận hành](OPERATIONS.md). Đặt AI_CONFIG trong thư mục riêng quyền 0700 trên ổ cục bộ hỗ trợ liên kết cứng. Cấp khóa chỉ đọc, gồm quyền đọc giao dịch và thông báo. Đưa khóa và bí mật webhook vào môi trường qua kho bí mật, tách khỏi Sandbox và Git.
- Chạy `node deployment.mjs check-merchant` rồi `node deployment.mjs check-dollar`. Xác nhận miền HTTPS và [đường dẫn thanh toán mặc định](https://developer.paddle.com/build/transactions/default-payment-link/). Dành riêng đích thông báo cho lần thử, giữ nguyên nội dung và chữ ký. Dịch vụ này không xử lý thông báo của người mua khác.
- Cần một [giao dịch](https://developer.paddle.com/api-reference/transactions/get-transaction/) được chuẩn bị riêng, trạng thái ready, tự động thu, đúng người mua, một sản phẩm được duyệt và một giá cố định 100 cent USD gồm thuế. Điền thêm customer và transaction vào mục acceptance bên cạnh product và price. Lệnh dưới đây không tạo đơn hay đăng ký.
- Chạy `node dollar-acceptance.mjs serve-1-usd`. Chỉ chuyển tiếp GET tại đường dẫn chính xác /checkout?_ptxn= với mã đơn đã chọn và POST /webhooks/paddle đến cổng 127.0.0.1 được in ra. Giới hạn người xem trang ở chủ tài khoản, giữ riêng URL và tắt ghi nhật ký dữ liệu yêu cầu. Dùng URL do Paddle trả về. Không chuyển tiếp API nội bộ.
- Kiểm tra người mua và tổng cuối trong Paddle. Dừng nếu đổi tiền, khác 1 USD, có gia hạn hoặc đã có lần thanh toán trước. Sau 15 phút máy chủ ngừng nhận kết nối mới. Thao tác này không hủy đơn hoặc phiên đã mở ở Paddle.

## Sau khi trả tiền hoặc bị gián đoạn

1. Không trả tiền lần nữa khi chưa rõ kết quả. Sau [webhook](https://developer.paddle.com/webhooks/about/respond-to-webhooks/) đã xác thực, máy chủ lưu hai mã tham chiếu trong tệp .receipt cạnh cấu hình. Giữ nguyên đường dẫn và ánh xạ của đơn. Không sửa tệp bằng tay.
2. Nếu thiếu biên nhận hoặc lần gửi đầu bị đánh dấu `failed` dù đã có tệp, chạy `node dollar-acceptance.mjs receive-only`. Chỉ nối lại đường dẫn webhook trong 15 phút. Với `needs_retry`, đợi Paddle thử lại. Với `failed`, yêu cầu [gửi lại thông báo gốc](https://developer.paddle.com/api-reference/notifications/replay-notification/) từ dashboard. Không mở lại checkout.
   - Paddle cấp mã thông báo mới cho cùng sự kiện. Giữ nguyên biên nhận đầu và các tệp `.receipt.replay-*` cạnh nó. Mỗi tệp chỉ lưu mã sự kiện và mã thông báo.
   - Nếu lần đầu đã thất bại hẳn, lệnh kiểm tra đọc các lần gửi lại đã nhận. Chỉ chấp nhận lần Paddle xác nhận đã giao đúng sự kiện, đơn, khách và đích thông báo. Nếu máy đã dùng phiên bản cũ làm mất mã gửi lại, mở chế độ chỉ nhận và yêu cầu gửi lại từ thông báo gốc.
3. Chạy `node dollar-acceptance.mjs verify` khi Paddle đã cập nhật. Nếu còn chờ, kiểm tra dashboard và lặp lại riêng bước đọc này. Đối chiếu [thông báo](https://developer.paddle.com/api-reference/notifications/get-notification/), tiền đã thu, điều chỉnh và [hóa đơn](https://developer.paddle.com/api-reference/transactions/get-invoice-pdf/). Kết quả notificationOrigin bằng replay chỉ chứng minh lần gửi lại. Phải kiểm tra riêng đường truyền tự động. Lệnh xác nhận có liên kết, chưa kiểm tra nội dung PDF hoặc email.
4. Đóng chuyển tiếp, xác nhận trạng thái đơn trên Paddle, đóng giá thử và lưu kết quả đối soát. Nếu có hoàn tiền hoặc sai lệch, kiểm tra thủ công trước khi tiếp tục. Không cấp hạn mức AI. Vẫn cần nghiệm thu riêng đăng ký, gia hạn, hủy và thu hồi quyền.
