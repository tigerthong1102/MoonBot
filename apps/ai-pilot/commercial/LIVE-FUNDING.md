# Kiểm soát vốn cho thuê bao AI

Đây là quy tắc dự phòng trong mã Live, chưa kích hoạt dịch vụ bán hàng. Mức dự phòng không làm tăng khoản thu của khách. Không tự nạp tiền, tăng giới hạn hoặc thay đổi giá.

## Đọc số liệu

| Chỉ tiêu | Cách tính |
|---|---|
| Vốn có thể dùng | Lấy mức thấp nhất giữa trần đã duyệt, trần lifetime của workspace và tổng tín dụng đã mua. Trừ chi phí đã ghi nhận và quỹ dự phòng riêng. |
| Đã cam kết | Hạn mức ghi trên đơn chờ, phần chưa dùng của các kỳ đã trả và toàn bộ chi phí đang giữ, kể cả sau khi kỳ kết thúc. |
| Dự phòng gia hạn | Một kỳ tiếp theo cho từng thuê bao đang chờ hoặc còn gia hạn. Dùng hạn mức lớn hơn giữa kỳ đã mua và gói dự kiến theo phiên bản hợp đồng. Khoản mua một lần không có dự phòng gia hạn. |
| Vốn cho đơn mới | Phần còn lại sau khi trừ cam kết và dự phòng gia hạn. Nếu thiếu, màn hình hiển thị khoản cần bù. |

Khi sổ còn trống, vốn khả dụng cho một đơn Starter, Plus, Pro, Super, Ultra hoặc Max theo danh mục sáu gói lần lượt là 16, 32, 80, 160, 320 hoặc 800 USD. Một đơn mỗi gói cần tổng cộng 1.408 USD. Đây là tiền trả trước cho AI, trước khi tính quỹ dự phòng riêng. Khách chỉ trả một tháng theo giá niêm yết. Kỳ tiếp theo chỉ được cấp khi xác nhận thanh toán.

Khi chỉ thiếu dự phòng kỳ tới, dừng nhận thêm đơn và nâng hạn mức. Khách vẫn có thể sử dụng kỳ đã trả, mở lại liên kết của đơn đã được giữ vốn, hạ gói hoặc hủy gia hạn. Hạ gói giữ mức dự phòng cũ tới khi thanh toán kỳ mới. Nếu thiếu cả vốn cho nghĩa vụ hiện tại hoặc số liệu đã quá 30 giây, dừng cấp khóa và gọi AI trả phí. Vẫn tiếp nhận thanh toán đã phát sinh và đối soát chi phí.

## Hợp đồng tạm dừng và khoản chi chưa khớp

Paddle có thể [thu tiền khi mở lại gói](https://developer.paddle.com/api-reference/subscriptions/resume-subscription/). Luôn dự phòng một kỳ cho thuê bao tạm dừng, có lịch mở lại hoặc chưa rõ lý do ngừng gia hạn. Chỉ giải phóng dự phòng kỳ kế tiếp sau khi Paddle trả trạng thái đã hủy hoặc xác nhận thuê bao đang hoạt động có lịch hủy. Khi khách rút lịch hủy, hệ thống tính lại ngay sau khi nhận trạng thái mới. Nếu thiếu vốn, cần kiểm tra số dư trước kỳ thu. Hạn mức đã trả được theo dõi riêng.

Khi chi phí báo về cao hơn mức tạm giữ, hệ thống tạm dừng suy luận và ghi cảnh báo cost_overrun. Kiểm tra **Chờ đối soát** trong quản trị. So sánh khoản giữ held, số nhà cung cấp báo reported và mức vượt đã quan sát observed. Đơn vị là phần triệu USD. Dự phòng theo giá trị lớn nhất cho đến khi đối soát được, kể cả khi kỳ đã hết hạn. Không tự trừ phần chênh vào tài khoản khách. Nếu biên lai chưa khớp, giữ khoản chờ, đối chiếu với nhà cung cấp và kiểm tra đơn giá mô hình. Chỉ bật lại sau khi đã kiểm tra chi phí, xác nhận ngân sách đủ và xử lý nguyên nhân.

Khi nâng cấp, sao lưu cả sổ. Cột scheduledAction của ai_contracts tách lịch hủy khỏi lịch tạm dừng. Sổ cũ chỉ có renew bằng 0 vẫn giữ dự phòng cho đến lần xác minh tiếp theo. Bảng ai_cost_excess lưu các khoản vượt. Khi quay lui, giữ cả hai phần này và dừng nhận đơn, cấp khóa, suy luận cho đến khi đối soát xong. Bản cũ có thể dự phòng thiếu.

## Quy trình của chủ sản phẩm

1. Dùng tài khoản cấp vốn và workspace riêng. Đối chiếu [tổng tín dụng và mức dùng](https://openrouter.ai/docs/api/api-reference/credits/get-credits) và [ngân sách workspace](https://learn.openrouter.ai/courses/openrouter-for-admins/set-up-workspaces). Không dùng chung số dư với dịch vụ chi tiền độc lập.
2. Trong cấu hình dịch vụ, khai báo liveFunding gồm workspace, ceilingMicros và reserveMicros. Hai số là số nguyên theo đơn vị một phần triệu USD, do chủ sản phẩm duyệt. Trần của nhà cung cấp không được lớn hơn trần đã duyệt. Không dùng xác nhận trả trước thủ công của môi trường thử.
3. Kiểm tra vốn khi mở bán, trước kỳ gia hạn và khi có cảnh báo. Đối chiếu cả đơn đang chờ trong Paddle trước khi giải phóng tiền dự phòng. Cơ chế nội bộ không ngăn Paddle tự gia hạn và không hủy liên kết đã phát hành. Nếu thiếu tiền, giữ đóng đơn mới, xác minh số dư và quyết định bổ sung vốn hoặc xử lý thuê bao trước hạn thu.
4. Bảo toàn bảng ai_funding_history khi sao lưu và phục hồi. Khi quay lui, dừng nhận đơn, cấp khóa và gọi AI trả phí trước khi đổi phiên bản. Giữ sổ giao dịch, khoản giữ, hạn mức và chi phí đã ghi nhận. Nếu nhà cung cấp ghi chi phí trước lúc sổ chốt, hệ thống có thể dự phòng dư. Mức chênh lớn nhất vẫn được giữ sau khi khởi động lại. Cần đối chiếu lịch sử trước khi điều chỉnh, không tự giải phóng phần này.
