# Diễn tập khôi phục sổ thương mại V1

**Nếu mất thư mục `AI_AUTHORITY` hoặc không xác minh được lịch sử của nó, giữ dịch vụ ở trạng thái dừng.** Bản xuất cũ có thể thiếu giao dịch đã chốt, khoản đang giữ và lệnh tạm dừng. Phục hồi từ riêng bản xuất có thể cấp lại hạn mức đã sử dụng.

## Chạy thử ngoại tuyến

Dùng Node 24.2+ trên máy POSIX. Từ thư mục gốc của kho mã, chạy hai lệnh sau.

```sh
node scripts/recovery-drill.mjs
node --test apps/ai-pilot/commercial/recovery-drill.test.mjs
```

Chương trình chỉ dùng sổ sandbox tự tạo trong thư mục tạm. Nó từ chối đối số, bỏ qua đường dẫn sổ và cấu hình dịch vụ trong môi trường, không mở máy chủ hay gọi nhà cung cấp. Tiến trình con tự dừng bằng SIGKILL khi đang ghi dở một giao dịch. Tiến trình chính kiểm tra dữ liệu khôi phục, xuất một dòng JSON rồi xóa thư mục thử. Mã thoát khác 0 nghĩa là chưa đủ bằng chứng để xác nhận diễn tập thành công.

## Cách đọc kết quả

Đơn vị tiền là micro-USD. Cột tổng đã trừ bao gồm cả phần đang giữ.

| Mốc | Số kỳ được cấp | Đã chốt | Đang giữ | Tổng đã trừ |
| --- | ---: | ---: | ---: | ---: |
| Bản xuất ban đầu | 1 | 17 | 0 | 17 |
| Sau khi khôi phục | 1 | 48 | 500 | 548 |

- `interrupted: recovered` xác nhận khoản 31 đã chốt và khoản giữ 500 còn nguyên sau khi SQLite đọc lại WAL. Thao tác xóa số đã dùng và mở lại dịch vụ trong giao dịch chưa hoàn tất bị hủy.
- `replay: unchanged` xác nhận cùng một thanh toán vẫn trả về kỳ cũ và cùng một biên nhận không làm tăng chi phí. Số tiền hay mã giao dịch mâu thuẫn bị từ chối. Yêu cầu chưa có kết quả vẫn bị chặn khi thử gửi lại.
- `staleExport: rejected` xác nhận bản xuất ban đầu không thể dùng để mở lại dịch vụ hoặc bị ghi đè bằng lệnh khôi phục.
- `missingExport: rebuilt_from_authority` xác nhận có thể tạo bản xuất mới từ sổ gốc và mở lại với các thao tác chi tiêu đã tạm dừng.
- `missingAuthority: quarantined` xác nhận cả ba lệnh mở và khôi phục đều bị từ chối khi thiếu sổ gốc. Bản sao SQLite chỉ được đọc để kiểm tra toàn vẹn, khóa ngoại và tổng tiền. Chương trình không tái tạo quyền chi tiêu.

## Khi xảy ra sự cố

1. Dừng tiếp nhận đơn, cấp khóa, gửi yêu cầu AI và chi trả. Ngăn dịch vụ tự khởi động lại. Xác nhận không còn tiến trình ghi. Bảo toàn riêng thư mục authority, bản xuất, WAL và các tệp đi kèm. Ghi nhận thời điểm, mã sự cố và bản mã nguồn đang chạy. Giữ khóa mã hóa ở nơi riêng.
2. Xác định tình trạng theo bảng dưới. Với hai lệnh khôi phục, dùng đường dẫn `AI_EXPORT` mới chưa tồn tại và giữ nguyên `AI_AUTHORITY`. Chỉ chạy thủ tục sandbox theo [hướng dẫn vận hành](./OPERATIONS.md). Không xóa tệp `active`, WAL hoặc đổi con dấu SHA-256 để ép mở sổ.

| Hiện tượng | Cách xử lý |
| --- | --- |
| Tiến trình bị ngắt, còn đúng sổ gốc và dấu `active` | Dùng `recover-interrupted`. SQLite tự xử lý WAL tại chỗ. |
| Mất bản xuất hoặc bản xuất bị lùi, còn nguyên sổ gốc đã đóng sạch | Cách ly bản cũ. Dùng `restore-new` để tạo bản xuất mới từ sổ gốc. |
| Mất authority, dấu kiểm tra không khớp, hoặc nghi cả hai bản bị lùi | Cách ly các bản còn lại, giữ dịch vụ đóng. Không dùng `init-empty` hoặc sao chép bản xuất vào sổ gốc. |

3. Trước khi cho phép hoạt động lại, đối chiếu độc lập từng thanh toán, kỳ quyền lợi, hoàn tiền, tranh chấp, yêu cầu AI, biên nhận chi phí, trạng thái khóa, lệnh thu hồi và chi trả. Ghi nhận mọi chênh lệch. Giữ nguyên khoản chờ nếu thiếu bằng chứng. Không gửi lại yêu cầu có thể đã tính phí.
4. Chỉ mở lại sau khi xác nhận tính liên tục của sổ gốc, kiểm tra các lệnh tạm dừng, xác minh nguồn vốn và có phê duyệt của người vận hành. Nếu mất authority, cần quy trình tái lập sổ được đối chiếu và phê duyệt riêng. Khi còn thiếu bằng chứng, tiếp tục dừng.

Diễn tập kiểm tra một máy và dữ liệu giả lập. Hai thư mục trong cùng ổ tạm không chứng minh khả năng chịu lỗi vật lý. Việc phát hiện bản xuất cũ phụ thuộc vào authority còn nguyên trên vùng lưu trữ độc lập. Cần có bằng chứng ngoài ổ để phát hiện trường hợp cả sổ gốc và bản xuất cùng bị lùi.
