# Tra cứu khách hàng và hóa đơn

1. Đăng nhập bằng tài khoản quản trị. Kiểm tra nhãn **Thử nghiệm** hoặc **Thanh toán thật** trước khi xử lý yêu cầu.
2. Trong **Tra cứu khách hàng và hóa đơn**, chọn loại mã và nhập nguyên mã. Với Paddle, dùng số hóa đơn trên biên lai, mã giao dịch hoặc mã thuê bao. Không dùng email, số thẻ hoặc đường dẫn thanh toán.
3. Kiểm tra tên gói, kỳ, trạng thái hợp đồng và mã đối soát. Muốn xem toàn bộ lịch sử, tìm lại bằng mã tài khoản. Mỗi lần tải tối đa 20 kết quả. Dùng **Xem các kỳ trước** để tiếp tục.
4. Đối chiếu giá và thuế của kỳ đã thanh toán. Nếu có điều chỉnh, xem trạng thái trước khi kết luận số tiền còn lại. Số liệu chưa xác định không có nghĩa là bằng không.
5. Đối chiếu hạn mức với số đã dùng, đang giữ và còn lại. Một kỳ cũ hoặc bị tạm giữ vẫn có thể còn số dư trên sổ. Kiểm tra cả trạng thái cấp quyền trước khi kết luận khách dùng được AI.

Kết quả lấy từ sổ nội bộ tại lúc tìm. Tìm lại để cập nhật sau khi xử lý sự kiện Paddle. Đơn chưa cấp kỳ không có số dư. Tra cứu không tự thu, hoàn tiền, cấp thêm hạn mức hoặc tạm dừng tài khoản.

Nếu chưa thấy kết quả, kiểm tra môi trường, loại mã, chữ hoa và chữ thường rồi xem hàng đợi sự kiện. Không tạo đơn thay thế chỉ vì chưa thấy hóa đơn. Không chia sẻ ảnh toàn bộ bảng quản trị với khách.
