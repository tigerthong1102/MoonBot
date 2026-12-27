# Kiểm thử đơn hàng và sổ Zalo

## Đối chiếu mô hình

Từ gốc kho mã, chạy các lệnh sau bằng Node có hỗ trợ tệp TypeScript.

```sh
node --experimental-strip-types scripts/testing/zalo-ken-benchmark.mjs
node --experimental-strip-types scripts/testing/zalo-ken-benchmark.mjs --input > /tmp/ken-samples.txt
```

Chỉ gửi nội dung mẫu cho mô hình thử nghiệm. Lưu câu trả lời JSON vào tệp riêng rồi chạy lệnh sau.

```sh
node --experimental-strip-types scripts/testing/zalo-ken-benchmark.mjs /tmp/ken-response.json
```

Bộ kiểm thử tính điểm riêng cho Ken và mô hình. Mỗi dòng phải khớp mã, trạng thái, số lượng và sáu khoản tiền. Trạng thái nghiệp vụ và số tiền được chủ xác minh là đầu vào. Bộ thử không đánh giá việc tự nhận diện tiền vào tài khoản ngân hàng. Không câu trả lời nào của mô hình có quyền thay đổi sổ. Từng tình huống dùng cửa hàng mới, gửi trùng sự kiện và đọc lại sau khi khởi động lại. Giao dịch thu thêm được thử lại bằng phiên bản cũ.

## Máy chủ thử riêng

Chỉ áp dụng cho môi trường thử nghiệm đã được phép triển khai. Dùng tài khoản Cloudflare đã kiểm tra, tên mới và khóa ngẫu nhiên. Không dùng mã Zalo, dữ liệu khách hoặc tên dịch vụ đang vận hành. Tài khoản Cloudflare có thể phát sinh chi phí.

```sh
DIR=$(node scripts/testing/zalo-acceptance/prepare.mjs)
node_modules/.bin/wrangler deploy --dry-run --config "$DIR/wrangler.json"
```

Khi được phép triển khai, chạy lệnh sau. Đối chiếu tên Worker và tên miền của tài khoản trước khi dùng địa chỉ HTTPS vừa nhận làm giá trị URL.

```sh
node_modules/.bin/wrangler deploy --config "$DIR/wrangler.json"
node scripts/testing/zalo-acceptance/exercise.mjs "$DIR" "$URL"
node scripts/testing/zalo-acceptance/exercise.mjs "$DIR" "$URL" --inspect
```

Đường dẫn `/v1/exercise` chỉ xử lý 1.000 mẫu cố định. Mỗi giao dịch ghi sổ và đánh dấu sự kiện trong cùng một thao tác SQLite. Lượt thứ hai phải ghi thêm 0 đơn. Chế độ kiểm tra đọc lại tổng đã lưu và không thêm đơn. Mỗi lượt thử dùng bốn yêu cầu song song, tối đa mười đơn mỗi yêu cầu. Bộ thử không đo hạn mức hay tốc độ của nhà cung cấp tin nhắn.

Đường dẫn `/v1/sync` phục vụ đối chiếu phiên bản đã mã hóa cho ba phiên chỉ đọc. Mỗi phiên có khóa riêng. Dữ liệu được tách khỏi sổ mẫu. Thư mục tạm giữ khóa, chỉ dùng trên máy kiểm thử. Không đưa tệp trong đó vào kho mã hay đính kèm báo cáo. Sau hai giờ tính từ lúc tạo cấu hình, dịch vụ từ chối truy cập và đặt lịch xóa dữ liệu thử. Khi kết thúc, kiểm tra tên rồi gỡ riêng Worker thử bằng Wrangler. Không dùng thời hạn này cho sổ người bán.

Máy chủ thử không có cổng đăng nhập khách hàng, không sở hữu mã bot và không gửi tin qua Zalo. Dịch vụ bán hàng cần định danh người bán, hạ tầng nhận tin liên tục, sao lưu và thử khôi phục độc lập.
