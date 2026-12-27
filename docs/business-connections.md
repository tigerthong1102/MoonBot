# Kết nối thiết bị và phần mềm bán hàng (Thử nghiệm)

Trong **Kết nối ứng dụng**, chọn **Máy in**, **POS**, **KiotViet Retail** hoặc **Sapo Web**. Mỗi mục có nút kết nối riêng. Dùng cùng tài khoản StartupBot trên các thiết bị. Trên điện thoại, liên kết mở đúng màn hình web và có thể yêu cầu đăng nhập.

## Tự in khi khách chốt đơn

1. Tại quầy, cài máy in trong hệ điều hành và chọn đúng khổ giấy. Mở StartupBot trên máy tính. Kết nối bot Zalo của cửa hàng và lưu bảng giá trước khi nhận đơn.
2. Chọn **Máy in → Kết nối**. Nếu có nhiều cửa hàng, chọn đúng nguồn đơn. Chọn máy và khổ 58 hoặc 80 mm. Dùng **In thử** để kiểm tra giấy, dấu tiếng Việt và số tiền.
3. Chọn **Ghép và tự in đơn mới** rồi xác nhận trên máy tính. Khi bật ghi nhớ, ứng dụng dùng kho khóa của máy để nối lại lúc mở, miễn phiên tài khoản còn hiệu lực. Sau 30 ngày quầy không kết nối, hãy ghép lại. Nếu máy không hỗ trợ lưu an toàn hoặc bạn bỏ chọn ghi nhớ, quyền in hết sau 12 giờ.

Giữ máy tính tại quầy chạy StartupBot và có mạng. Có thể thu nhỏ ứng dụng. Không cần mở Zalo trên máy tính hoặc giữ điện thoại sáng. Quầy kiểm tra hàng đợi khoảng 7 giây một lần khi rảnh. Chỉ đơn mới được chốt sau khi bật mới tự in. Báo giá, tin trùng và đơn cần duyệt không tự in. Chủ có thể tắt tự in hoặc ngắt máy từ web hoặc điện thoại. Phiếu đã gửi cho hệ điều hành có thể vẫn in sau khi ngắt.

Khi nhiều cửa hàng dùng chung máy in, đối chiếu tên và mã cửa hàng ngay dưới mã đơn. Hai cửa hàng có thể cùng có đơn DH001. Kiểm tra dòng lưu ý chế biến và số tiền còn thu tại thời điểm in. Nếu sau đó khách chuyển thêm tiền, hãy mở sổ để xem số dư mới nhất.

Nếu máy in lỗi, ứng dụng dừng lấy phiếu mới ở quầy đó. Hãy kiểm tra giấy, đối chiếu các phiếu chưa rõ kết quả và ghép lại khi máy đã sẵn sàng. Đơn đã hoàn tất nhưng chưa từng in có thể được chọn thủ công khi còn trong ca.

## In bằng tin nhắn Zalo

Trong **Máy in → Ra lệnh in từ Zalo**, chọn **Ghép tài khoản của tôi**. Sao chép lệnh và nhắn riêng cho đúng bot cửa hàng. Nhập sáu số bot gửi về trước khi lệnh ghép hết hạn. Khi quá năm phút, tạo lệnh mới. Đừng gửi mã cho người khác.

Nhắn **In DH001** từ tài khoản đã ghép, thay DH001 bằng mã đơn cần in. Bạn cũng có thể nhấn biểu tượng máy in trên đơn. Lệnh dùng mã đơn, không gọi mô hình AI. Tin Zalo vẫn tính theo hạn mức của nhà cung cấp.

**Đã gửi tới máy in** nghĩa là hệ điều hành đã tiếp nhận. Hãy kiểm tra tại quầy nếu hết giấy, mất mạng hoặc chưa rõ kết quả. Phiếu chưa chuyển sau 15 phút sẽ đợi chủ chọn lại. Phiếu có thể đã in sẽ không tự gửi lần nữa. Nếu cần in lại sau khi sửa, kiểm tra bản cũ, xác nhận đã kiểm tra rồi chọn in lại bản hiện tại. Phiếu thay thế có dấu riêng. Đây là phiếu làm việc nội bộ.

## Chuyển đơn sang phần mềm bán hàng

- [KiotViet Retail](https://www.kiotviet.vn/huong-dan-su-dung-kiotviet/retail-ket-noi-api/public-api/) dùng tên gian hàng, mã ứng dụng và mã bí mật của ứng dụng. Kiểm tra chi nhánh nhận đơn. KiotViet Nhà hàng có API khác.
- [Sapo Web](https://help.sapo.vn/ung-dung-rieng-private-apps) dùng phần tên trước .mysapo.net và khóa ứng dụng riêng. Kiểm tra kho thực hiện đơn trong Sapo. Kết nối này không chọn chi nhánh POS cụ thể.

Chỉ nhập khóa vào biểu mẫu kết nối. Cấp quyền đọc danh mục, đọc chi nhánh nếu cần và thêm quyền tạo đơn nếu muốn chuyển đơn. Từ thẻ của nhà cung cấp, xem trước thay đổi giá và xác nhận trước khi áp dụng. Chỉ cập nhật giá cho hàng khớp duy nhất theo tên, đơn vị và có mã hàng duy nhất bên nhận. Không ghi đè tồn kho trong StartupBot. Có thể xóa khóa đã lưu bằng cách ngắt kết nối.

Trong **POS**, chọn nguồn đơn, nơi nhận và đơn khách tự lấy mới chốt, chưa thu tiền, không phí giao và có số lượng nguyên. Đối chiếu từng dòng, mã hàng, giá và tổng tiền rồi đồng ý chuyển. Thao tác có thể thay đổi tồn kho bên nhận. Không chuyển thông tin liên hệ khách. Không tự tạo hóa đơn, thu tiền hay điều khiển máy quẹt thẻ. Chuyển được đơn qua API không bảo đảm máy POS tự in. Để ra giấy, hãy ghép máy in tại quầy.

Nếu mất phản hồi, kiểm tra bên nhận trước khi đánh dấu đã đối chiếu. Khi sửa hoặc hủy đơn đã chuyển, chủ cần chỉnh bên nhận. Mở **Doanh thu và công nợ → Bàn giao tại quầy** để xem lại theo sổ, kể cả khi đã ngắt bot. Không có lệnh tự gửi lại đơn chưa rõ kết quả.

## Đối chiếu khi đổi ngày

Ngày in và ngày chuyển sang phần mềm bán hàng được ghi riêng. Nếu in trước nửa đêm rồi chuyển đơn sáng hôm sau, hãy tra cứu từng ngày để đối chiếu hai thao tác. Chỉ xác nhận trên trạng thái mới nhất. Khi khách hủy đơn đã chuyển, cần kiểm tra cả phần mềm bán hàng trước khi chốt ca.

## Phạm vi kiểm thử

Các luồng dùng API nghiệp vụ riêng, qua phiên StartupBot đã xác minh. Khóa thiết bị chỉ ở máy quầy. Phiếu không cần gửi tới dịch vụ in bên ngoài. Bản thử được kiểm tra bằng máy in IPP mô phỏng và phản hồi nhà cung cấp giả lập. Cần nghiệm thu từng mẫu máy in, trình điều khiển và tài khoản bán hàng thật trước khi dựa vào kết quả tự động trong ca bán hàng.
