# Kiểm soát ngân sách thử nghiệm

Chỉ áp dụng cho sổ thương mại sandbox. Giá và quyền lợi danh nghĩa của gói vẫn giữ nguyên. Mỗi kỳ thử dùng tối đa 0,20 USD, tổng trần khóa từng cấp tối đa 0,60 USD. Máy chủ từ chối workspace có trần lifetime trên 1 USD hoặc có lịch đặt lại.

## Cách đọc bảng điều hành

- `exposure.funding` là nghĩa vụ danh nghĩa trong kỳ. `exposure.sandbox` là dự toán giới hạn riêng của thử nghiệm. Các khoản dùng đơn vị một phần triệu USD.
- `pending` đếm đơn chưa cấp kỳ. Mỗi đơn giữ một suất trong cùng giao dịch ghi đơn. Khi hệ thống xác nhận thanh toán, suất đó chuyển sang kỳ đã trả. Đơn chưa rõ kết quả tiếp tục giữ suất cho tới khi có bằng chứng kết thúc.
- `committed` cộng các khoản đang giữ với hạn mức thử còn lại của kỳ đã trả và suất chờ. Kỳ bị tạm dừng hoặc đã trả trước vẫn được bảo lưu. `held` bao gồm cả yêu cầu của kỳ cũ chưa đối soát. `keyCommitted` tính cả khóa đã hết hạn, đang tạo hay đã tắt.
- `workspaceRemaining` lấy trần lifetime trừ chi phí đã chốt trong sổ này. Dùng workspace riêng. Chi ngoài sổ có thể làm số thực tế thấp hơn. [OpenRouter dùng chung số dư giữa các workspace](https://openrouter.ai/docs/guides/features/workspaces/overview).
- `capacity` là số thấp hơn giữa phần workspace còn lại và nguồn vốn ghi nhận. `headroom` tính tiếp giới hạn khóa và các cam kết. `newOrders` là số suất còn nhận được. Trạng thái `funded` vẫn có thể đi kèm 0 suất mới.
- Dữ liệu đo quá 30 giây chuyển sang `unknown`. Kiểm tra lại ngân sách trong trang quản trị. Khi thiếu vốn hoặc không đủ bằng chứng, máy chủ chặn đơn mới, cấp khóa và gửi yêu cầu AI. Hệ thống vẫn ghi nhận quyền đã trả và đối soát yêu cầu cũ. Không tự nạp tiền, không thay đổi lệnh tạm dừng thủ công.

## Khi khóa workspace không đọc được số dư

Mặc định, lỗi đọc [số dư tài khoản](https://openrouter.ai/docs/api/api-reference/credits/get-credits) sẽ chặn chi. Không mở rộng quyền chỉ để chạy thử. Chỉ khi người vận hành đã xác minh độc lập khoản trả trước dành riêng cho thử nghiệm và có biên bản, họ có thể thêm đối tượng `sandboxPrepaid` vào tệp `AI_CONFIG` rồi khởi động lại dịch vụ.

| Trường | Yêu cầu |
| --- | --- |
| `workspace` | Trùng chính xác ID workspace của dịch vụ |
| `micros` | Số nguyên dương tối đa 600000 cho toàn bộ vòng đời sổ. Máy chủ trừ cả chi phí đã chốt trước đó |
| `checkedAt`, `expiresAt` | Thời điểm xác minh và hết hạn theo mili giây Unix, hiệu lực tối đa 24 giờ |
| `evidence` | Mã biên bản nội bộ dài 1–80 ký tự, dùng chữ ASCII, số, dấu chấm, gạch nối hoặc gạch dưới. Không ghi thông tin cá nhân hay khóa |

Chỉ riêng HTTP 403 tại `/credits` cho phép dùng khai báo này. Trần workspace vẫn phải xác minh được. Nguồn `declared` do người vận hành chịu trách nhiệm, số dư tài khoản vẫn hiển thị `unknown`. Nếu nhà cung cấp đã báo thiếu vốn từ lúc xác minh, cần đối soát lại trước khi dùng khai báo mới. Số dư thực đọc được luôn ưu tiên. Lỗi mạng hoặc dữ liệu không hợp lệ không được thay bằng khai báo.

Đây là kiểm soát cục bộ. Không thể khóa số dư toàn tài khoản trước các khoản chi ở workspace khác. Cần theo dõi riêng các kỳ tự gia hạn do Paddle thực hiện và các thay đổi ngoài sổ. Cơ chế này không bật bán thật, hủy gia hạn hay thu hồi quyền của khách hàng.

Bảng ai_funding_low có tối đa một dòng, giữ thời điểm gần nhất nhà cung cấp báo số dư thấp hơn trần workspace kể cả khi chưa có đơn. Khi quay về mã cũ, giữ lại bảng và lịch sử, tắt cấu hình sandboxPrepaid cho tới khi kiểm tra lại.

Khi sao lưu hoặc khôi phục, giữ cả bảng `ai_funding_history` cùng sổ yêu cầu và mã workspace. Nếu số liệu nhà cung cấp cập nhật chậm, hệ thống tiếp tục trừ tiền đã đối soát tại máy. Khi số liệu nhà cung cấp đến trước, mức dự phòng có thể cao hơn chi phí thực. Đối chiếu hai nguồn trước khi điều chỉnh. Không xóa bảng để mở thêm đơn.
