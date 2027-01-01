# Zalo Bot trong StartupBot

Đây là luồng thử có giới hạn trên dịch vụ tài khoản. Chưa bật cho khách thương mại. Sổ vận hành dùng để quản lý và đối chiếu nội bộ. Trước khi dùng dữ liệu thật phải kiểm tra quyền kết nối của từng bot, phí và chế độ lưu dữ liệu.

## Khi một người tự quản lý cửa hàng

Khách nhắn bot riêng của cửa hàng trên Zalo. Chủ mở quầy trong StartupBot để xử lý đơn, kiểm tra tiền và xem các cửa hàng cùng tài khoản. Quầy dùng dịch vụ chung, không thao tác thay chủ trên màn hình điện thoại.

- Nói “Ken ơi, cài StartupBot vào Zalo” để mở kết nối. Bot có sẵn trong cấu hình chỉ cần xác nhận. Với bot riêng chưa cấu hình, nhập mã do Zalo cấp vào ô bảo mật. Không dùng mật khẩu cá nhân.
- Hỏi “Ken ơi, hôm nay cần làm gì trên Zalo?” để xem việc đang chờ. Kiểm tra đơn cần hoàn, thay đổi của khách, đơn tự lấy, đơn giao và công nợ.
- Chạm hình bút ở đơn để sửa hàng, số lượng, địa chỉ, lời dặn hoặc cọc đã kiểm tra. Ken tính lại tổng trước khi gửi báo giá mới. Nếu bếp đã nhận, phải xác nhận bếp đã dừng và chờ khách chốt lại. Đơn đã giao cho tài xế hoặc hoàn tất không sửa theo cách này.
- Nói “Ken, soạn phiếu DH012 cho bếp”. Mẫu cho bếp không kèm địa chỉ hoặc tiền, tài xế chỉ thấy địa chỉ và tiền còn phải thu. Phiếu cho khách không chứa thông tin nội bộ. Lệnh soạn chỉ mở bản nháp. Chọn người nhận sau khi xem lại. Khi máy khác cập nhật đơn, quầy khóa phiếu cũ sau khi nhận thay đổi.
- Hỏi “Hôm nay bán được bao nhiêu?” hoặc “Hôm nay ai còn nợ?” để mở báo cáo ngày. Nếu một khách có nhiều đơn còn nợ trong cùng sổ, mở **Khách còn nợ nhiều đơn** để soạn một tin đối chiếu. Chỉ ghi thu sau khi kiểm tra giao dịch. Có thể ghi nhận từng phần trong Báo cáo.
- Sổ ca chỉ tính đơn của ca đang mở. Báo cáo tính theo thời điểm hoàn tất và thời điểm nhận tiền. Đơn 115.000 ₫ gồm 100.000 ₫ tiền hàng và 15.000 ₫ phí giao. Đã nhận trước 35.000 ₫, sau đó thu thêm 5.000 ₫ thì còn 75.000 ₫. Thu nợ ca trước không làm tăng doanh thu ca sau.
- Quầy và mẫu in mặc định theo tiếng Việt hoặc tiếng Anh của ứng dụng. Quầy dùng tiếng Anh khi chưa hỗ trợ ngôn ngữ đang chọn. Giữ tên thật, hàng hóa, nội dung khách nhắn, lịch sử gốc và mẫu chủ tự nhập. Luồng nhận đơn tự động trên Zalo hiện ưu tiên hội thoại tiếng Việt.

## Kết nối từ mục Kết nối ứng dụng

1. Mở **Kết nối ứng dụng**, chọn **Zalo** và bấm **＋**. Có thể tìm “Zalo API” hoặc dùng dấu cộng trong ô nhập tin nhắn. Thẻ Zalo dùng logo có sẵn trong ứng dụng. Không cần cài thêm tiện ích hay nhập khóa Composio cho Zalo.
2. Trên bản đã cấu hình dịch vụ tài khoản, đăng nhập StartupBot nếu được hỏi. Nếu chưa có bot cấu hình sẵn, dán mã của bot cửa hàng vào ô **Mã Bot (Token)**. Chọn **Kết nối Zalo**. StartupBot xóa ô nhập sau khi nhận mã. Không dán mã vào ô nhập tin nhắn.
3. Đối chiếu tên bot và tài khoản. Chỉ sau khi bạn đồng ý, dịch vụ mới lưu mã đã mã hóa, đăng ký và xác minh đường nhận tin. Nếu bot đang dùng ở dịch vụ khác, StartupBot dừng để tránh gián đoạn.
4. Nếu chưa có bảng giá, chọn nhận tin trước hoặc thêm bảng giá ngay. Muốn xem lại, bấm cùng nút Zalo để mở quầy đang kết nối. Thẻ trong danh mục là lối mở quầy. Xem trạng thái thực trong **Tổng quan vận hành**.

Khi bản dựng chưa có địa chỉ dịch vụ, desktop cục bộ mở phần thử ghép bot có giám sát nếu được bật. Giao diện web độc lập chỉ có mô phỏng trong trường hợp đó. Không nhập mã thật vào bản mô phỏng. Zalo Bot API là luồng dành cho bot, không cấp quyền vào toàn bộ tin nhắn cá nhân. Kết nối OA có quy trình riêng.

## Kết nối từ điện thoại

Trên ứng dụng di động, đăng nhập tài khoản StartupBot và mở **Kết nối → ＋ → Zalo**. Chọn **Mã Bot (Token)** để nhận tin bán hàng. Nếu chưa có mã, mở **Hướng dẫn lấy mã Bot** bên dưới nút kết nối. Dán mã, chọn **Kết nối Zalo**, kiểm tra đúng cửa hàng rồi đồng ý. Sau khi kết nối, bạn có thể mở lại cửa hàng ngay trong mục **Kết nối**.

Nếu bạn có tài khoản doanh nghiệp, chọn **API Zalo OA** để xác minh hồ sơ bằng OA ID và mã truy cập OA. Mở **Hướng dẫn lấy API Zalo OA** để xem các bước. Hiện kết nối này chỉ đọc thông tin hồ sơ. Để đổi mã, chọn **Thêm OA hoặc đổi mã**. Giữ kín mã, đừng chia sẻ với ai.

Trong màn hình chat tài khoản `/mobile` đã bật dịch vụ, nhắn “Ken ơi, cài Zalo vào giúp mình nhé” hoặc chọn **＋ Kết nối Zalo**. Nếu có nhiều cửa hàng, chọn đúng cửa hàng. Ken kiểm tra bot và đường nhận tin. Chủ cần xác nhận đúng tên bot, quyền, hạn mức và phí. Với bot cấu hình sẵn, chỉ cần bấm đồng ý. Nếu chưa có mã, lấy mã trong Bot Manager rồi nhập một lần vào ô bảo mật. Không gửi mã vào chat.

- **Có bảng giá** → Xem lại bảng giá và chọn **Đồng ý kết nối và tự nhận đơn**. Ken tự đăng ký và kiểm tra webhook. Nếu đã có dịch vụ khác quản lý, Ken dừng lại.
- **Chưa có bảng giá** → Chọn **Đồng ý kết nối và nhận tin**. Ken xin phép khách và hiển thị tin trong nhật ký. Khi sẵn sàng, chọn **Bật tự nhận đơn**, nhập bảng giá hoặc tải lên Excel, điền phí giao và duyệt. Chỉ xử lý đơn mới. Ken không dùng giá mẫu cho khách.
- **Đồng bộ** → Dùng cùng một tài khoản StartupBot và chọn cùng cửa hàng trên các thiết bị. Các kết nối thử nghiệm với KiotViet, Sapo, máy in và POS có mục riêng. Liên kết từ ứng dụng di động mở phần thiết lập trên web. Máy in cần máy tính đã ghép với máy in và đang hoạt động.
- **Chạy nền** → Dịch vụ HTTPS nhận tin qua Bot API, không sử dụng bàn phím, chuột, màn hình, ứng dụng Zalo hay danh bạ trên thiết bị. Không cần để máy tính cá nhân hoạt động khi dịch vụ được lưu trữ trên máy chủ. Khi nghiệm thu trên máy cá nhân, máy chủ thử phải tiếp tục chạy.

## Quản lý sau khi kết nối

Khi đã bật bán hàng, mở cửa hàng để xem bốn mục sau.

- **Đơn hàng** · Tìm theo mã đơn, khách hoặc mặt hàng. Giao xong chỉ cập nhật trạng thái giao hàng. Sau khi kiểm tra đã nhận đủ tiền còn thiếu, chọn **Ghi nhận đã thu** trên đơn và xác nhận đúng số tiền. Thao tác này chỉ ghi sổ.
- **Tin nhắn** · Xem câu hỏi của khách và câu trả lời của Ken. Khi mở cảnh báo, kiểm tra nội dung trước khi gửi trả lời.
- **Kho** · Xem số lượng đã giữ và còn có thể bán. Mở **Thêm mặt hàng** để nhập tên, giá và số lượng. Dùng web hoặc máy tính để theo dõi nhập xuất và đặt mức cảnh báo sắp hết hàng.
- **Sổ ca** · Xem tổng đơn hoàn tất, tiền đã thu và còn phải thu. Trên web hoặc máy tính, có thể mở báo cáo, ghép bếp, kho hoặc người giao hàng, đặt mẫu phiếu, mã QR và bảng giá.

### Báo cáo

Trên desktop chọn **Doanh thu và công nợ**. Chọn kỳ và cửa hàng, hoặc xem tất cả. Khi có hơn 5 đơn nợ, có thể tìm theo mã đơn, mã khách hay tên cửa hàng, kể cả khi đơn chưa hiện ở trang đầu. Số bên dưới ô tìm chỉ cộng những khoản phù hợp. Khi xuất tệp, báo cáo vẫn gồm cả kỳ và cửa hàng đang chọn.

## Thử trên máy

Trong bản làm việc đã cài các gói khóa phiên bản, chạy `node --experimental-strip-types scripts/testing/zalo-shop-lab.mjs --open`. Nếu trình duyệt không tự mở, dùng địa chỉ loopback in trong Terminal. Chỉ dùng địa chỉ đó trên chính máy đang chạy. Không chia sẻ đường dẫn. Ctrl+C đóng phiên. Sau một giờ phiên tự dừng. Dữ liệu mô phỏng nằm trong thư mục thử tạm thời.

Để thử ô mã với bot giả lập, dùng `node --experimental-strip-types scripts/testing/zalo-shop-lab.mjs --api --open`. Chọn **＋ Kết nối Zalo → Dùng mã mẫu → Đồng ý kết nối và tự nhận đơn**. Đóng quầy rồi gửi “2 cơm gà tự lấy” để đối chiếu báo giá 90.000 ₫. Chế độ này chỉ nhận mã mô phỏng cho từng cửa hàng.

1. Chọn Bếp Mây rồi bấm **＋ Kết nối Zalo** và đồng ý. Bạn cũng có thể mở **Ra lệnh cho Ken trong StartupBot** và gửi câu lệnh có sẵn. Để thử bảng Excel, mở **Sổ ca → Bảng giá và xuất sổ**, tải bảng giá hiện tại, chỉnh giá, chọn lại tệp rồi xem trước và lưu.
2. Mở **Bếp hoặc kho** và **Bên giao hàng**, tạo mã cho từng vai trò. Trong bản thử, người nhận giả lập tự gửi mã. Xác nhận đúng người cho từng vai trò. Trên hệ thống thật, người nhận phải nhắn riêng cho bot và chủ phải đối chiếu tài khoản trước khi bật.
3. Đóng sổ. Dùng nút bước tiếp theo để đóng vai khách, bếp và tài xế. Khi thử thủ công, dùng đúng mã có phiên bản trong báo giá của Ken. Bếp nhắn “Xong DH001”. Tài xế nhắn “Đang giao DH001” khi xuất phát rồi “Đã giao DH001” khi giao xong. Khách tự lấy không nhận thông báo đang giao.
4. **Thử 100 khách** tạo thêm 100 yêu cầu, chưa có khách xác nhận. Có thể tìm theo mã đơn, khách, địa chỉ hoặc tên mặt hàng. Ca thử thứ hai bán theo khối lượng. Chọn Tiệm Cam và kết nối để xem cả hai trong **Tổng quan vận hành**.
5. Trên tài khoản thử có quyền, lệnh “Hãy cài đặt StartupBot vào Zalo” mở thiết lập. “Xuất sổ Zalo ra Excel”, “Lưu báo cáo Zalo vào ghi chú” và “Xuất đơn hàng Zalo ra Word” chọn định dạng. Ở màn hình chat web, lệnh xuất rõ ràng tải tệp cục bộ. Liên kết từ thiết bị khác chỉ mở nơi chọn tải sau khi kiểm tra phiên.

## Kiểm thử đồng bộ bằng ứng dụng desktop

Chạy `pnpm exec electron scripts/testing/zalo-desktop.smoke.mjs` trên máy có giao diện. Cửa sổ tài khoản StartupBot dùng hồ sơ tạm, máy chủ cục bộ, tài khoản và Zalo mô phỏng. Kiểm tra đăng nhập, nút ＋ Zalo, lệnh xuất PDF theo tháng, tin đến lặp, hỏi địa chỉ thiếu, cập nhật báo giá trong hội thoại và đóng cửa sổ khi đổi chủ. So sánh dữ liệu với phiên API điện thoại và phiên web độc lập. Kiểm tra này không thay cho cài đặt bản phát hành trên ba thiết bị thật.

## Thử tải, xử lý tin trùng và giới hạn ca

Chạy tại thư mục gốc dự án với các phụ thuộc đã khóa. Các lệnh dưới dùng tài khoản tạm, Bot API giả lập và HTTP trên máy cục bộ. Không dùng token thật.

- `node --experimental-strip-types scripts/testing/zalo-shop-peak.mjs` gửi ba đợt, mỗi đợt 1.000 yêu cầu, với tối đa 32 kết nối đến dịch vụ cùng lúc. Đối chiếu báo giá, sự kiện lặp, chốt đơn đúng người, hết hàng, đơn vượt ca, khởi động lại và đọc lại Excel. Đặt `STARTUPBOT_ZALO_QA_DIR` thành thư mục trống nếu muốn giữ tệp Excel. Tùy chọn `--raw` mở trực tiếp các kết nối không giới hạn để phân biệt giới hạn hệ điều hành và xử lý nghiệp vụ.
- Thêm `--self-service` để kiểm thử 1.000 đơn trên tài khoản mới chưa có cấu hình. Kịch bản kiểm tra mã bot giả lập, xác nhận một lần cùng bảng giá, kiểm tra đường nhận tin rồi mới gửi các đợt đặt hàng.
- Thêm `--edge` để thử 1.000 kết nối HTTPS riêng qua [cấu hình HAProxy thử](zalo-webhook.haproxy.cfg). Cần OpenSSL hỗ trợ `req -addext` và HAProxy có TLS. Có thể chỉ định đường dẫn chương trình bằng `STARTUPBOT_QA_HAPROXY`. Lệnh tự tạo chứng thư riêng một ngày, kiểm tra chứng thư trên máy gửi, chỉ mở cổng loopback và dọn sau khi kết thúc. Cổng này chỉ nhận POST tới đường dẫn webhook cụ thể. Phía dịch vụ vẫn kiểm tra khóa bí mật theo bot. Không thay cấu hình cổng của ứng dụng đang chạy.
- `node --experimental-strip-types scripts/testing/zalo-shop-shift.mjs` kiểm tra một ca 1.000 đơn có giao hàng qua các đợt nhỏ. Đối chiếu từng biên nhận giả lập, tiền hàng, phí giao, thu hộ, xác nhận thu trùng và giữ công nợ khi mở ca mới.

Mỗi cửa hàng có hàng đợi riêng. Tối đa 32 sự kiện được xử lý cùng giao dịch. Chỉ trả thành công cho thay đổi đã ghi vào SQLite. Khi hai bản tin cùng mã nhưng khác nội dung, tách bản tin lỗi, giữ thứ tự các bản hợp lệ và trả lỗi cho bản xung đột. Đơn tới giới hạn 1.000 trong ca vẫn được xử lý tiếp. Ken báo cho chủ về yêu cầu ngoài ca và xếp tin chưa nhận đơn cho khách theo hạn mức. Đơn mới cần được kiểm tra trong nhật ký.

Khi chuẩn bị mở thật, dùng HTTPS công khai cho đúng đường dẫn nhận tin trên tên miền của dịch vụ. Đối chiếu [quy trình đăng ký](https://bot.zapps.me/docs/apis/setWebhook/) và [xác minh webhook](https://bot.zapps.me/docs/apis/testWebhook/) với Zalo. Mẫu HAProxy chỉ chạy cục bộ, giới hạn 32 kết nối vào dịch vụ, không tự gửi lại POST. Lớp đợi trước khi ghi sổ không bền khi máy chủ dừng. Đo lại độ trễ xác nhận HTTP, tỷ lệ gửi trùng, lượng tin chờ, khả năng khôi phục và hạn mức thực trước khi tiếp nhận tải thật. Tách thời gian trả HTTP khỏi thời gian bot trả lời khách.

## Điều kiện chạy dịch vụ

Tận dụng xác thực của [dịch vụ tài khoản](README.md). Chỉ một tiến trình sở hữu sổ SQLite. Nhà vận hành cung cấp HTTPS cho đường nhận sự kiện và giao diện. Tách log truy cập, che đường dẫn chứa bí mật và không ghi thân yêu cầu hay tiêu đề xác thực. Tệp cấu hình riêng chỉ cho chủ hệ thống đọc, ví dụ quyền 0600 trên POSIX. Các biến bổ sung gồm

- `STARTUPBOT_MOBILE_ACCOUNT_CHAT=1` và `STARTUPBOT_MOBILE_ORIGIN` là nguồn HTTPS công khai của dịch vụ thử.
- `STARTUPBOT_ZALO_OFFICIAL_PILOT=1` và `STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT=1`. Dịch vụ thương mại mặc định tắt kết nối Zalo. Để chạy riêng trong môi trường đã kiểm tra, cần `STARTUPBOT_LIVE_ZALO=1`, `STARTUPBOT_LIVE_MOBILE_ORIGIN` khớp đúng địa chỉ HTTPS cấu hình riêng cho ứng dụng và `STARTUPBOT_LIVE_ZALO_DIR` là đường dẫn tuyệt đối thực, thuộc tài khoản chạy dịch vụ, quyền 0700. Sổ `zalo.sqlite` riêng dùng quyền 0600, khóa riêng và chỉ một tiến trình. Phiên đăng nhập lưu trong bộ nhớ. Giữ nguyên tên miền tài khoản và tên miền ứng dụng khi phục hồi sổ. Chỉ dùng Bot API, không bật đăng nhập QR trong cấu hình này. Dịch vụ kiểm tra quyền tài khoản trước khi xử lý. Xác minh quy trình thu hồi quyền và xóa dữ liệu liên dịch vụ trước khi mở cho khách.
- `STARTUPBOT_ZALO_MAX_IN_FLIGHT` mặc định 1, tối đa 16. Khi lớn hơn 1 phải đặt `STARTUPBOT_ZALO_SENDS_PER_SECOND` theo giới hạn đã kiểm chứng của bot. Vẫn áp dụng mức chặn trong 24 giờ. Chỉ gửi đồng thời cho khách và đơn khác nhau. Bếp, tài xế và mã thanh toán đi theo thứ tự. Nếu thiếu biên nhận sau khi gửi, kiểm tra nhật ký trước khi tiếp tục. Không dùng tốc độ của bài mô phỏng làm hạn mức thật.
- `STARTUPBOT_ZALO_STORE_KEY` là khóa ngẫu nhiên 32 byte dạng base64 riêng cho sổ. Bảo quản cùng phương án sao lưu an toàn. Không sử dụng lại khóa ví.
- Đặt `STARTUPBOT_PACKAGE_MOBILE_ORIGIN` lúc dựng giao diện web và desktop bằng cùng địa chỉ với `STARTUPBOT_MOBILE_ORIGIN`. Thẻ Zalo chỉ mở địa chỉ HTTPS dạng `https://<tên-miền-con>.startupbot.ai` không có tên đăng nhập, cổng, dấu gạch chéo cuối hay tham số. Liên kết mở `/mobile#zalo` và không mang theo mã bot hoặc thông tin phiên. Không lấy địa chỉ nhận mã từ tin nhắn hay danh mục bên ngoài.
- Mặc định chỉ các cửa hàng khai báo sẵn có quyền kết nối. Để cho phép chủ mới tự kết nối một bot, nhà vận hành đặt `STARTUPBOT_ZALO_SELF_SERVICE_LIMIT` thành số nguyên từ 1 đến 10000. Đây là mức chặn lượt gửi trong 24 giờ cho từng quầy tự tạo. Kiểm tra phí và hạn mức được phép trước khi đặt. Khi bật, **mọi tài khoản đã xác thực đủ điều kiện dùng chat tài khoản và chưa có cấu hình riêng** đều có thể đăng ký. Quầy mới dùng vị trí `self` dành riêng, không tự bật bán hàng. Bot đã dành cho người khác vẫn bị chặn. Tắt tùy chọn sẽ ngừng phục vụ quầy tự tạo. Nếu chuyển sang dịch vụ khác, ngắt kết nối trong quầy trước khi tắt tùy chọn.
- `STARTUPBOT_ZALO_STORES_FILE` trỏ đến tệp JSON chứa danh sách các tài khoản quản lý riêng. Không cần tệp khi chỉ dùng tùy chọn tự kết nối. Những tài khoản đã khai báo vẫn chỉ có các vị trí đã cấp. Mẫu không có thông tin đăng nhập

```json
[
  {
    "owner": "pilot-owner-id",
    "slot": "main",
    "label": "Bếp chính",
    "limit": 100,
    "shop": {
      "products": [{ "name": "Cơm chiên", "unit": "suất", "price": 50000, "limit": 100 }],
      "fee": 15000
    }
  }
]
```

Một chủ có thể có nhiều vị trí `slot`. Không trùng cặp chủ và vị trí hoặc tái dùng định danh bot giữa các vị trí. Nếu cấu hình chưa có bảng giá, chủ có thể nhận tin trước rồi duyệt bảng giá sau. `limit` ở cấp tài khoản là mức chặn lượt gửi trong 24 giờ. Mức này độc lập với hạn mức [sendMessage của Zalo](https://bot.zapps.me/docs/apis/sendMessage/). Mức trong dòng sản phẩm là tồn đầu ca.

## Ưu tiên API chính thức và sự đồng ý

- **Zalo Bot API** dành cho bot riêng của cửa hàng. [Tạo bot qua Zalo Bot Manager](https://bot.zapps.me/docs/create-bot/), nhập mã một lần trong ô mật khẩu và kiểm tra tên bot. Không gửi mã qua chat. Vị trí chưa cài sẵn ưu tiên mã do chủ cung cấp. Nếu cấp sẵn cho đúng chủ, cấu hình riêng thêm `botId` và `token`. Thao tác kiểm tra bot không ghi đè webhook hoặc bật nhận đơn.
- **API Zalo OA** dùng OA ID và mã truy cập do Zalo cấp. Chọn API Zalo OA, nhập hai thông tin rồi bấm **Kết nối API Zalo OA**. Mã lưu dưới dạng mã hóa cho riêng chủ tài khoản. Luồng này chỉ đọc hồ sơ. Có thể làm mới và ngắt kết nối ngay tại đây. Mã hết hạn cần được thay mới. Nhận và gửi tin OA cần cấu hình cấp quyền và webhook riêng.
- Không tự mở QR. Chỉ bật `qrAllowed` với `botId` và không có `token` khi đã xác nhận quyền. Người dùng phải chọn riêng QR (`useQr: true`). [Hướng dẫn QR trợ lý cá nhân](https://bot.zapps.me/docs/build-personal-assistant-with-open-claw/) không xác nhận quyền dùng chung cho bot bán hàng của StartupBot. Không dùng đăng nhập cá nhân để thay thế quyền API.
- **Chủ cửa hàng** xem phạm vi, phí, bảng giá, lưu trữ và điều khoản trước khi đồng ý. Dịch vụ yêu cầu phiên đang chờ, tài khoản đã kiểm tra, `consent: true`, `automation: true` và đúng `termsVersion` tại bước `activate` khi tự nhận đơn. Nếu chỉ nhận tin, yêu cầu `inboxOnly: true`, `automation: false` và chưa có bảng giá. Bước `startSales` yêu cầu chủ duyệt bảng giá và tự động hóa. Sổ ca hiển thị thời điểm và phiên bản đã chấp thuận. Chủ được tạm dừng, ngắt kết nối hoặc thu hồi mã phía Zalo.
- **Khách nhắn riêng** nhận thông báo trước khi tạo đơn. Tin ban đầu không tự trở thành đơn. Khách nhắn “Đồng ý” rồi gửi lại yêu cầu, hoặc chủ động gửi “Đồng ý cho bot xử lý đơn: …” sau khi đã đọc thông báo. Đừng tự chèn câu này trong tích hợp thực. Quầy mô phỏng có ô đánh dấu riêng cho khách mẫu. Bỏ chọn để thử luồng chưa đồng ý. Quyền tạm lưu 7 ngày, giới hạn theo cửa hàng và cuộc trò chuyện. “Dừng bot” dừng xử lý tự động, hủy tin chưa gửi cho khách này và giữ đơn dở để chủ kiểm tra. Tin đã gửi hoặc đang chuyển có thể không thu hồi được.
- Rà soát [điều khoản nền tảng](https://bot.zapps.me/docs/terms/), [quy định về bảo vệ dữ liệu cá nhân](https://datafiles.chinhphu.vn/cpp/files/vbpq/2025/7/91qh.signed.pdf#page=6) và [quyền người tiêu dùng](https://congbaocdn.chinhphu.vn/CongBaoCP/VanBan/2023/6/39843/45917-1-2023865-86619-2023-qh15.pdf#page=19) trước khi triển khai. Chốt bên xử lý dữ liệu, đầu mối tiếp nhận yêu cầu, thời hạn, nhà cung cấp, quy trình xóa và xử lý khiếu nại với người phụ trách pháp lý. Giới hạn trách nhiệm chỉ trong phạm vi pháp luật cho phép.

## Tính tiền và trách nhiệm

- Tên hàng và đơn vị phải khớp. Giá là số đồng nguyên dương do cửa hàng duyệt. Excel cần một trang gồm tên hàng, đơn giá và tồn đầu ca nguyên, thêm cột đơn vị nếu cần. Giới hạn 50 mặt hàng và 512 KB. Có thể nhập 50000 hoặc chuỗi “50.000 ₫”. Không nhận công thức, cột hoặc dòng ẩn có dữ liệu, liên kết trên ô dữ liệu hay tên trùng sau chuẩn hóa.
- Ken tra bảng, cộng tiền hàng và một phí giao mỗi đơn. Khách tự lấy được miễn phí giao. Trước khi chốt, kiểm tra lại tồn. Không tự làm tròn phần nhỏ hơn một đồng. Các yêu cầu có hẹn giờ, giảm giá, điều kiện riêng, đổi đơn hoặc thông tin mâu thuẫn được giữ để duyệt khi không thể xử lý theo quy tắc. Câu “đã chuyển tiền” không xác nhận tiền về.
- Chỉ coi tiền là đã thu khi chủ ghi nhận. Đơn hủy có cọc cần xác nhận hoàn trước khi chốt ca. Chưa có kết nối ngân hàng, kê khai thuế, phần mềm kế toán, đặt lịch hoặc tổng đài. Tệp ghi chú là văn bản UTF-8. Không tự gửi dữ liệu cho ứng dụng hay người nhận khác.
- Bảng tổng hợp phân tách tiền hàng, phí giao, tiền thu trên đơn xong, đặt trước, còn thu, thu hộ và khoản hoàn cần kiểm tra. Không cộng tiền thu hộ vào doanh thu lần nữa. Tra cứu chi tiết bằng cặp tài khoản và mã đơn. Tệp xuất bỏ địa chỉ, hội thoại, ID khách, khóa và lệnh của người vận hành.
- Hội thoại và thông tin liên hệ khách được dọn sau 7 ngày. Sổ riêng lưu lâu dài trên máy chủ, kể cả sau khi ngắt kết nối. Sổ giữ mã khách nội bộ, mặt hàng, giá theo đơn và các lần ghi tiền. Việc xóa tài khoản chủ cũng xóa sổ. Giữ bản sao lưu của cơ sở dữ liệu và khóa mã hóa ở hai nơi an toàn, kiểm tra phục hồi trước khi dùng thật. Không thể phục hồi đơn đã dọn từ bản cũ. Mốc chuyển đổi là ngày chốt ca hoặc lần cập nhật còn lưu, được đánh dấu ước tính.
- Mở **Doanh thu và công nợ** để chọn ngày, tháng, năm hoặc tất cả cửa hàng. Kỳ tính theo giờ Việt Nam. Có thể hỏi “Ken, tổng kết doanh thu, công nợ tháng 12/2025” hoặc “Xuất sổ Zalo năm 2025 ra Excel”. Doanh thu hàng tính khi giao xong, tách phí giao. Tiền thực nhận gồm cọc và thu nợ theo ngày xác nhận. Trừ tiền hoàn khi chủ xác nhận đã trả. Chi tiết có thể có đơn cũ chuyển kỳ, dùng trang Tổng hợp để tính doanh thu.
- Khi còn nợ, chọn chuyển công nợ lúc mở ca mới. Mở đúng đơn trong kỳ hiện tại, kiểm tra tiền về và nhập số thu từng lần. Số dư cuối kỳ trước được giữ nguyên. Không ghi thu hồi tố. Tệp tải về nằm trên thiết bị người tải.
- Chủ có thể chuyển giữa Ken, Bán hàng và Marketing. Đây là các quy tắc khác nhau trên cùng kênh. Chưa ghép phiên AI Twin hay kênh khác. Tài khoản web và ứng dụng khách dùng chung lịch sử. Chat desktop mở quầy trong trình duyệt. Chưa kiểm thử máy thật.

## Khi khách gõ tắt hoặc sai tên hàng

- Ken đối chiếu từng từ với bảng giá của cửa hàng. Ví dụ, nếu quán chỉ có một món gà, “cho e 2 ga tu lay” có thể đủ để báo giá. Nếu quán có nhiều món gà, Ken hỏi khách chọn món, giữ số lượng và cách nhận.
- Khi có một tên gần khớp, Ken hỏi lại, chẳng hạn “Bạn muốn đặt 2 × Cơm gà phải không? (Mình hiểu ‘cmo ga’ là ‘Cơm gà’.)” Trả lời **Đúng rồi** hoặc **dung roi** chỉ xác nhận tên món để xem giá. Không dùng cách sửa chữ này cho số lượng, giá, địa chỉ, thông tin thanh toán hoặc mã hàng.
- Khi Ken đoán sai, khách có thể nhắn **Không phải** rồi gửi lại tên và số lượng, hoặc sửa luôn như “Không, 1 cơm chay, tự lấy”. Ken bỏ số lượng và địa chỉ của phỏng đoán trước. Nếu khách chỉ nhắn “Đúng rồi” khi đã có báo giá, Ken nhắc lại báo giá để khách xem mã chốt.
- Khi khách vẫn trả lời không rõ hoặc đổi sang một yêu cầu mâu thuẫn, xem đơn **Cần duyệt** trong StartupBot. Kiểm tra tin gốc, chỉnh đơn rồi để khách xác nhận báo giá mới. Ken chỉ chuyển bếp và xếp phiếu tự in sau khi khách chốt đúng mã hiện tại.

## Chia sẻ và lưu kết quả

- Mở **Doanh thu và công nợ** hoặc **Chia sẻ phiếu** trên đơn. Dùng **Sao chép**, **Soạn để chuyển tiếp** để sửa nội dung hoặc dán thêm, rồi **Chia sẻ**. Thao tác này không chỉnh số liệu gốc. Thiết bị không hỗ trợ bảng chia sẻ sẽ chuyển sang sao chép. Người dùng chọn ứng dụng và người nhận.
- Chọn **Xuất báo cáo kỳ này** hoặc **Lưu phiếu** trên đơn đã hoàn tất. Các định dạng gồm Excel, PDF, XML, Word và TXT. Có thể ra lệnh “Ken, xuất sổ Zalo tháng 12/2025 ra PDF” hoặc “Xuất sổ Zalo ra XML”. Nếu gõ “XLM”, Ken hỏi lại trước khi dùng định dạng XML. Trong cửa sổ xác nhận, chọn đồng ý nếu đúng. Trong cuộc trò chuyện, gửi lại câu lệnh đã sửa mà Ken gợi ý. Hủy nếu bạn muốn một định dạng khác.
- Kiểm tra đúng tài khoản, kỳ, số còn phải thu và nội dung trước khi chuyển tiếp. Người nhận có thể lưu bản sao. Thay đổi sổ hoặc tắt QR không thu hồi bản đã tải hay tin đã gửi. Chỉ chia sẻ số liệu kinh doanh và phiếu cho người có quyền xem.
- Tệp xuất và nội dung chia sẻ không tự chèn tên, logo hay chữ ký của ứng dụng. Nếu chưa thiết lập mẫu phiếu, thông tin bên bán để trống. Mẫu đã lưu vẫn giữ tên và logo bạn chọn. Tệp XML dùng thẻ gốc `<ledger>`.
- PDF dùng phông Inter đóng gói cục bộ. Giấy phép đi kèm tại `/mobile/report-font-license.txt`. Nếu kỳ quá dài, chia nhỏ hoặc dùng Excel.

## Phiếu hộ kinh doanh và doanh nghiệp

1. Trong **Sổ ca → Mẫu phiếu** chọn loại hình, điền tên và địa chỉ đăng ký. Mã số thuế và mã chi nhánh là tùy chọn. Lưu trước khi hoàn tất đơn để giữ thông tin bên bán theo đơn. Thay đổi sau này không ghi đè mẫu đã chốt. Chọn **Ngừng dùng mẫu cho đơn mới** để gỡ cấu hình hiện tại.
2. Vào **Hoàn tất → Lưu phiếu → Loại phiếu**. Chọn phiếu bán hàng hoặc giao hàng. Có thể nhập riêng thông tin bên mua cho tệp đang tạo. Đóng mục này để loại bỏ. Ken không tự trích tên, mã số thuế hoặc địa chỉ từ tin nhắn khách để điền vào phiếu.
3. Kiểm tra số phiếu, thời điểm, hàng hóa, đơn vị, số lượng, giá, phí giao, số tiền bằng chữ, đã nhận, còn thu và vị trí ký. Lưu PDF, Excel, Word, XML hoặc TXT. Đây là mẫu đối chiếu nội bộ, không phải hóa đơn điện tử, phiếu thu tiền mặt hoặc chứng từ thuế. Không tự suy ra thuế suất hay xác nhận thu tiền từ lời nhắn của khách.

Tham khảo [Luật Kế toán, Điều 16](https://congbaocdn.chinhphu.vn/180507251028987904/2026/3/31/469126-1774925150_v1_1774926294_signed.pdf#page=10), [Thông tư 152/2025/TT-BTC](https://vanban.chinhphu.vn/?docid=216533&pageid=27160) và [Thông tư 99/2025/TT-BTC](https://congbao.chinhphu.vn/tai-ve-van-ban-so-99-2025-tt-btc-46529-59631?format=pdf#page=55). Đơn vị bán hàng cần dùng quy trình lập hóa đơn và chứng từ áp dụng cho mình.

## QR chuyển khoản tùy chọn

1. Mặc định tắt theo từng cửa hàng. Trong **Sổ ca → QR chuyển khoản**, chọn ảnh VietQR tĩnh do ứng dụng ngân hàng cấp cho tài khoản nhận tiền VND, chưa gắn số tiền, phí hay nội dung. Cắt gọn quanh mã. Hỗ trợ PNG, JPG hoặc WebP đến 5 MB. Khi thử ngoại tuyến hãy dùng **Tải QR giả lập**, mã thử có ngân hàng và tài khoản không có thật.
2. Nhập ghi chú ngắn nếu cần. Ken thêm mã đơn ở trước ghi chú. Quét thử đúng mã hiển thị và đối chiếu người nhận trong ứng dụng ngân hàng trước khi bật mã thật. Không chuyển tiền để kiểm tra. Việc đọc được mã chỉ xác minh cấu trúc dữ liệu.
3. Khi khách đã lấy hàng hoặc giao xong, có thể chọn hoàn tất không gửi QR cho riêng đơn đó. Khi bên giao hàng đã ghép xác nhận giao xong, dùng tùy chọn của cửa hàng. Nếu còn tiền phải thu dưới 500 triệu đồng, Ken dùng [sendPhoto](https://bot.zapps.me/docs/apis/sendPhoto/) gửi một ảnh riêng cho khách kèm lời cảm ơn, số còn thiếu, mã đơn và ghi chú. Mã tĩnh không điền sẵn tiền hay nội dung trong ứng dụng ngân hàng. Khách cần nhập và kiểm tra trước khi xác nhận.
4. QR không được gửi cho bếp hoặc tài xế. Phiếu PDF của đơn đủ điều kiện cũng có QR. Báo cáo tổng hợp không chứa QR. Mã được dựng lại từ dữ liệu đã đọc và lưu cùng cấu hình mã hóa của cửa hàng. Khi đổi hoặc xóa, tin còn xếp hàng chưa bắt đầu gửi sẽ không dùng lại mã cũ.
5. **Kiểm tra nhật ký** để biết Zalo có nhận yêu cầu hay chưa. Khi không có biên nhận chắc chắn, hàng đợi sẽ dừng để đối chiếu. Chỉ ghi thu sau khi xác minh tiền thực nhận. Ken không tự ghi đã thanh toán khi gửi QR hoặc khi khách báo đã trả.

## Tùy chỉnh phiếu và báo cáo

Trong đơn hoàn tất, mở **Chia sẻ phiếu → Lưu phiếu**. Với báo cáo, mở **Doanh thu và công nợ → Xuất báo cáo kỳ này**. Chọn **Chỉnh mẫu và logo** để thêm ảnh PNG, JPG hoặc WebP tối đa 4 MB, chọn vị trí, màu nhấn PDF, tiêu đề và lời nhắn. Mở **Tự bố trí nội dung** để đổi từng dòng, chèn dữ liệu từ sổ và chia cột bằng dấu |. Dùng tối đa 65 dòng, 6 cột, 2.400 ký tự. Xem trước rồi tải tệp. Chỉ **Lưu mẫu cho lần sau** khi muốn áp dụng lại trên các thiết bị. Mẫu lưu riêng theo sổ và loại phiếu. Báo cáo tổng có mẫu riêng.

Chỉnh mẫu không thay đổi tiền đã ghi sổ hay mã chuyển khoản. Tệp TXT chỉ có văn bản. Tệp PDF, Word và Excel có thể hiện logo. XML lưu ảnh ở dạng dữ liệu. Chỉ tải ảnh được phép dùng, không để thông tin cá nhân của khách trong mẫu dùng chung.

## Xử lý sự cố và thu hồi

Trong **Sổ ca**, kiểm tra số tin chờ và **Nhật ký**. Biên nhận xác nhận API đã nhận yêu cầu. Khi không rõ kết quả gửi, hàng đợi dừng để đối chiếu. Không phát lại tự động. Tin chờ quá 15 phút được bỏ qua khi đến lượt gửi và ghi vào nhật ký. Tạm dừng sẽ hủy các tin chưa gửi, tin đã gửi có thể vẫn tới nơi. Tin đến khi tạm dừng không được xử lý. Với sự cố quyền truy cập, vô hiệu hóa kênh và thu hồi mã tại nhà cung cấp.

Trước khi gỡ kết nối, đối soát, xuất sổ và kiểm tra tình trạng webhook. Ngắt kết nối xóa lịch sử trò chuyện và thông tin liên hệ thuộc kênh, giữ sổ kinh doanh. Sau khi ngắt, mở sổ kỳ hiện tại để đối chiếu các đơn còn mở. Xác nhận giao hoặc hủy theo thực tế. Với đơn hủy có cọc, chỉ xác nhận hoàn sau khi đã trả tiền. Không tự nhắn cho khách qua kênh đã ngắt. Không ghi đè webhook của dịch vụ khác. Khi quay lại phiên bản cũ, tắt nhận đơn, gỡ đúng đăng ký thử, giữ bản sao an toàn của dữ liệu và khóa nếu cần. Không chuyển bản sao pilot lên dịch vụ thương mại.

## Nguồn biểu trưng

Biểu trưng chữ Zalo trong `shared/zalo-mark.mjs` lấy từ [Simple Icons 16.31.0](https://github.com/simple-icons/simple-icons/blob/16.31.0/icons/zalo.svg) theo CC0 1.0. Tên và nhãn hiệu thuộc chủ sở hữu tương ứng.
