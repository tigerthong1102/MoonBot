# Quầy đơn Zalo cho chủ cửa hàng

## Dùng ngay không cần OA

Trong chat riêng đủ điều kiện, chọn **+ → Kết nối Zalo** hoặc nhập **Hãy cài đặt StartupBot vào Zalo**. Trên giao diện tiếng Việt chọn **Thử quản lý 100 đơn hàng** hoặc gõ **Quản lý đơn hàng Zalo** ngay trong chat. Lệnh trực tiếp mở quầy mẫu, không khởi tạo đăng nhập. Không nhập thông tin khách thật vào bản thử.

- Chọn DH100. Khách bổ sung địa chỉ, xác nhận đúng báo giá, nơi chuẩn bị báo đã xong, rồi bên giao xác nhận hoàn thành. Thử đổi địa chỉ khi bếp đang làm. Chờ khách chốt địa chỉ mới trước khi giao.
- Mở **Sổ ca → Chạy tiếp 80 đơn mẫu** để mô phỏng phần còn lại của ca. Khách, nơi chuẩn bị và đội giao đều là giả lập. Bản thử có sẵn 10 đơn đã xong. Sau khi chạy có 90 đơn hoàn tất và 10 đơn chờ chủ duyệt. Đơn tự nhập không tham gia thao tác này.
- **Cài đặt ca** cho phép thay toàn bộ hàng bán, đơn giá, số lượng còn bán, phí giao chung, nơi chuẩn bị, đội giao và chế độ kiểm tra. Chọn mở ca trống và xác nhận trước khi bỏ dữ liệu mẫu. Giá 0 nghĩa là cần chủ đặt giá. Có thể bổ sung giá ngay trong đơn bị giữ. Để tắt tự hỏi và báo giá, bỏ chọn mục tự động.
- **+ Tin đặt hàng** tạo một khách mới. Gửi thêm tin vào đúng đơn để giữ thông tin trước đó. Có thể nhập nhiều mặt hàng bằng dấu cộng. Giá do quầy cung cấp. Không nhận giá do người mua tự khai. Tự lấy không có phí giao.
- Hỏi “Menu”, “Phí ship bao nhiêu?” hoặc “Đơn của mình đến đâu rồi?” ngay trong đơn. Từ khóa chưa rõ, thay đổi sau báo giá, thanh toán, dị ứng, yêu cầu đặc biệt và hết hàng cần người kiểm tra. Các quy tắc tiếng Việt chỉ hỗ trợ một tập câu. Kiểm tra địa chỉ là kiểm tra cấu trúc, không xác minh vị trí.
- Bếp chỉ nhận mã, số lượng, loại hàng, ghi chú đã duyệt và cách nhận hàng. Phiếu giao có mã, địa chỉ và số tiền còn cần thu. Không ghi số điện thoại hay địa chỉ vào ghi chú cho bếp.
- Chỉ đối soát tiền sau khi kiểm tra chứng từ. Giao xong không tự ghi nhận người bán đã nhận tiền. Quầy tách phí giao, tiền hàng hoàn tất, tiền đã khớp, khoản chờ đối soát, tiền trả trước, thu hộ và đơn hủy có tiền cần kiểm tra. Không có giao dịch ngân hàng hay thao tác hoàn tiền thật.
- Tải sổ CSV nếu cần đối chiếu số liệu. Sổ không bao gồm nội dung tin hay tên và địa chỉ khách. Phiên quầy nằm trong bộ nhớ của cửa sổ. Đóng hoặc tải lại sẽ xóa ca. Không dùng thay sổ bán hàng thật.

## Chat tài khoản dùng chung

Ở pilot có mobileAccountChat và chat quản lý bởi StartupBot, các phiên desktop, web và ứng dụng đồng hành có thể mở cùng tài khoản, cùng hội thoại. Web có nút thử riêng. Nhập mỗi dòng dưới đây ở một phiên bất kỳ. Chỉ dùng dữ liệu mẫu.

    Quản lý đơn hàng Zalo
    Zalo thử: 2 cơm gà
    Zalo thử: 12 Lê Lợi, Quận 1
    Zalo thử: Chốt DH001-2
    Zalo thử: Bếp xong DH001
    Zalo thử: Đã giao DH001
    Zalo thử: Sổ ca

Mã trên ứng với hội thoại trống. Dùng mã hiển thị trong câu trả lời. Với nhiều khách, thêm tên trước dấu | vào từng tin, ví dụ “Zalo thử: An | 2 cơm gà”. Trong hội thoại mới, thử “Zalo thử: Ca trưa 100 đơn”, “Zalo thử: Phiếu bếp”, “Zalo thử: Phiếu giao”, “Zalo thử: Cần duyệt”, “Zalo thử: Nhắc khách”, “Zalo thử: Chạy hết ca”, “Zalo thử: Tồn kho” và “Zalo thử: Sổ ca”.

Lịch sử lưu theo chủ tài khoản và hội thoại, giới hạn hiện có là 80 lượt. Khôi phục diễn biến từ những lượt giả lập trong hội thoại đó. Thử lại cùng ID không tạo tin thứ hai. Xóa hội thoại xóa dữ liệu thử đi kèm. Lượt giả lập không nằm trong ngữ cảnh của model tính phí. Tệp HTML, quầy trong cửa sổ và chat tài khoản là các phiên riêng. Không đồng bộ kho khóa, hộp thư Zalo thật hoặc dữ liệu quầy cục bộ lên dịch vụ.

## Phạm vi hoạt động thật

Xem [kết nối có giám sát](zalo-owner-discovery.md). Trên máy Mac bật đúng pilot và quyền trả lời, chủ cửa hàng có thể mở **Tính đơn từ tin nhắn**, điền từng dòng tên hàng và đơn giá bằng đồng, nhập phí giao rồi áp dụng. Tính dựa trên một tin nguồn đang mở. Bảng giá trống ban đầu, chỉ tồn tại trong phiên. Không dùng giá mẫu hoặc mã đơn giả lập. Đề xuất là bản nháp. Người dùng kiểm tra hàng, người nhận và duyệt nội dung trước khi gửi. Trạng thái gửi chưa rõ phải đối chiếu trước khi tiếp tục.

Kết nối tài khoản thật, vận hành webhook bền vững, cấp quyền cho nhiều khách và nơi nhận việc, xác minh tồn kho thật, quyết toán, phí nhà cung cấp và phát hành đa nền tảng còn phải nghiệm thu riêng. Không tự đọc hộp thư cá nhân, gọi điện hoặc gửi tin đến bếp và người giao thật trong bản thử.

## Tái lập

Từ gốc repo đã cài dependency, dùng môi trường thử cô lập.

    node scripts/testing/zalo-lunch-demo.mjs > /tmp/startupbot-zalo-lunch.html
    pnpm exec vitest run zalo src/lib/relay-server.test.ts
    pnpm exec vitest run src/components/Composer.simple.test.ts scripts/testing/mobile-first-ui.test.mjs
    node --test electron/zalo*.node-test.mjs

Các test đối chiếu số đơn, mã xác nhận, thay đổi nội dung, số lượng còn bán, nhận tin lặp, xử lý lệnh cũ, đối soát, phân quyền và số lượt gọi mô hình. Kiểm tra Chrome với mạng bên ngoài bị chặn. Dùng đầy đủ quy trình QA và phát hành của repo nếu chuyển sang tài khoản và gói thật.
