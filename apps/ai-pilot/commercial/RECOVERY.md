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

## Thử mất máy với kho đối chiếu độc lập

Dùng cho sổ Sandbox **mới** trên POSIX. Tính năng này chỉ chịu được mất máy sau một mốc đóng sạch khi kho đối chiếu gốc còn nguyên. Nếu nghi kho này bị lùi, bị sao chép, mất khóa độc quyền hoặc mất cả hai nơi lưu, dừng và đối soát thủ công. Dấu băm không chứng minh một kho đã bị lùi còn mới. Không chọn bản sao theo ngày sửa tệp.

### Chuẩn bị trước sự cố

- Cấp vùng lưu trữ mã hóa độc lập có khóa SQLite, đổi tên nguyên tử và fsync đáng tin cậy. Chỉ gắn cho một máy ghi tại một thời điểm. Không dùng thư mục đồng bộ, snapshot chung với máy chủ hoặc hai bản sao của kho. Giữ khóa mã hóa dịch vụ ở nơi riêng.
- Cấu hình AI_RECOVERY_DIR cho mọi lần chạy từ khi khởi tạo sổ. Đặt ngoài AI_AUTHORITY và AI_EXPORT. Các thư mục cha phải tồn tại. Kiểm tra đúng thiết bị đang gắn. Chừa đủ dung lượng cho hai ảnh sổ và tệp tạm. Khi khởi tạo, cả ba đích phải chưa tồn tại. Không đặt lại biến này cho sổ cũ. Nếu bỏ biến trên sổ đã đăng ký, dịch vụ từ chối ghi.
- Từ thư mục apps/ai-pilot/commercial, chạy `node service.mjs init-empty` với PADDLE_ENVIRONMENT=sandbox theo [cấu hình riêng](OPERATIONS.md). Dùng `serve` và dừng sạch như trước. Không dùng máy chủ pilot. Trong khi ghi, tiến trình giữ khóa kho ngoài và mốc cũ mất hiệu lực trước khi chạy migration.
- Chỉ khi đã dừng, chạy `node service.mjs recovery-status`. Lưu mã mốc mới nhất và thời gian đóng trong nhật ký vận hành độc lập. Đối chiếu với nhật ký trước khi xử lý sự cố. Kho lưu ảnh đầy đủ của live.sqlite, dấu băm và thế hệ. Tệp khóa tiến trình được tạo mới ở máy thay thế. AI_EXPORT không phải nguồn để tái lập sổ. Khi có cảnh báo `checkpoint_retention_review`, kiểm kê riêng tệp cũ còn sót, kể cả tệp tạm sau ngắt điện.

### Thay máy

1. Cô lập máy cũ, tắt tự khởi động, ngắt lưu lượng, giữ các tác vụ chi tiền, ngăn máy cũ kết nối lại và xác nhận chỉ máy thay thế có quyền ghi vào **kho gốc**. Gắn kho, kiểm tra quyền 0700, mã sổ, nhật ký vận hành và môi trường. Chọn AI_AUTHORITY và AI_EXPORT mới, chưa tồn tại. Không khởi tạo sổ trống.
2. Xem `node service.mjs recovery-status`. Nếu trạng thái là `active`, bản ghi gần nhất có thể chưa nằm trong ảnh. Chỉ dùng `recover-interrupted` khi còn nguyên sổ gốc đúng thế hệ và WAL. Mất máy lúc này phải dừng. Nếu thấy `review`, tiếp tục đối soát trên máy đã nhận sổ. Không thực hiện lần nhận thứ hai.
3. Khi trạng thái là `clean` và đã xác nhận cô lập máy cũ, chạy `node service.mjs recover-cold "$GENERATION" old-host-isolated` với mã mốc đã kiểm tra. Đối số cuối là xác nhận của người vận hành. Chương trình không điều khiển hạ tầng. Ghi nhận mã mới ở trạng thái `review`. Lúc này máy cũ mất quyền ghi qua kho gốc, máy thay thế chưa được chạy dịch vụ. Nếu bị gián đoạn trước khi công bố mốc mới, kiểm tra lại trạng thái, cách ly đích dở dang và chỉ thử lại trên đường dẫn mới khi kho vẫn xác nhận mốc sạch cũ.
4. Dùng bản sao ngoại tuyến để kiểm tra dữ liệu theo mục 3 của quy trình sự cố trên. Kiểm tra riêng các giao dịch phát sinh muộn tại nhà cung cấp, khoản chưa chốt, hoàn tiền, tranh chấp, thu hồi và công việc hẹn giờ. Nếu có chênh lệch chưa được giải thích, giữ trạng thái `review`. Không tự động gọi AI, phát lại giao dịch hoặc chi hoa hồng.
5. Chỉ sau khi được phê duyệt, chạy `node service.mjs approve-recovery "$REVIEW_ID"` với **mã mới**. Lệnh này chỉ cho phép mở lại sổ. Thanh toán mới, cấp khóa và suy luận vẫn tạm dừng. Giữ tách biệt lưu lượng và chi trả cho đến khi đã xử lý mọi thông báo tồn, nghĩa vụ và lệnh thu hồi. Không mở lại đồng loạt các lệnh tạm dừng của người dùng hoặc model.

### Kiểm tra lại

Chạy `node --test apps/ai-pilot/commercial/checkpoint.test.mjs` từ gốc kho mã. Các tiến trình thử dùng thư mục tạm, cùng ổ đĩa, không dùng tài khoản thật. Bộ thử xóa sổ gốc, kiểm tra hai tiến trình cùng nhận một mốc và ngắt tiến trình giữa các lần ghi. Thử nghiệm này chưa chứng minh phần cứng chịu mất điện, tốc độ sao lưu ở quy mô khách hàng thật hoặc khả năng khôi phục khi mất kho độc lập.

## Bảo trì sổ Live ngoại tuyến

Chạy riêng `node offline-live.mjs` kèm lệnh bên dưới từ thư mục này trên máy POSIX. Công cụ chỉ xử lý tệp cục bộ. Không cần cung cấp khóa nhà cung cấp. Máy chủ `service.mjs` vẫn chỉ chạy Sandbox. Không có lệnh mở bán.

Đặt `PADDLE_ENVIRONMENT=live`, `AI_RECOVERY_DIR`, `AI_AUTHORITY` và `AI_EXPORT` trỏ tới ba vị trí riêng biệt, độc lập với Sandbox. Giữ thư mục lưu bản sao trên ổ bền vững tách khỏi máy chủ, mã hóa và bảo vệ quyền truy cập. Cần hỗ trợ khóa SQLite, đồng bộ ghi và đổi tên nguyên tử. Không quay lui cả máy chủ và kho sao lưu cùng lúc.

- Chỉ dùng `init-empty` cho lần đầu, khi chắc chắn chưa có sổ. Dùng `recovery-status` để đọc trạng thái và mã thế hệ. Trạng thái clean chỉ cho biết sổ đã đóng sạch.
- Nếu ở trạng thái active, chỉ dùng `recover-interrupted` với thư mục gốc còn nguyên và đường dẫn xuất mới chưa tồn tại. Nếu mất cả máy đang ghi, dừng để đối soát thủ công. Nếu chỉ mất tệp xuất khi sổ đóng sạch, dùng `restore-new` với đường dẫn mới.
- Khi mất máy đã đóng sạch, cô lập máy cũ trước. Giữ kho độc lập, dùng hai đường dẫn cục bộ mới rồi chạy `recover-cold <id> old-host-isolated`. So sánh thuê bao, hóa đơn, số dư, khoản giữ và chi phí hai nhà cung cấp với sổ mới. Chỉ sau đó dùng `approve-recovery <id-mới>` trên máy thay thế.
- Các lần khôi phục giữ tạm dừng nhận đơn, cấp khóa và suy luận. Không khởi động dịch vụ thu tiền. Nếu công cụ báo lỗi, giữ nguyên các tệp để điều tra, không tạo sổ trắng thay thế. Trước khi quay lui phần mềm, giữ lại kho và sổ Live, không dùng lệnh Sandbox với chúng.
