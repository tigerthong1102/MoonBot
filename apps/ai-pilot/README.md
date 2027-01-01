# Ví AI nội bộ của StartupBot

Pilot dùng Stripe **test mode** cho gói tháng, năm và credit mua một lần. Mã nguồn không có đường checkout live. Gateway dùng OpenRouter theo từng tài khoản. OpenRouter tính chi phí thật khi quản trị viên tự cấp khóa quản trị và chạy inference. Bộ test dùng nhà cung cấp giả lập, không cần khóa hoặc thẻ.

## Chạy trên máy thử

Dùng Node 24.2 trở lên và một thư mục dữ liệu riêng, bên ngoài repo. Dịch vụ chỉ lắng nghe trên 127.0.0.1. Để thử nhiều máy, chuyển tiếp cổng riêng đến cùng dịch vụ pilot và cùng cơ sở dữ liệu. Chỉ quản trị viên dịch vụ giữ database, các secret và quyền chạy CLI.

```sh
export STARTUPBOT_PILOT_DB=/path/to/private-pilot/wallet.sqlite
export STARTUPBOT_PILOT_AUTHORITY=/separate-protected-volume/pilot
# Chỉ chạy một lần cho pilot mới, cả hai đường dẫn phải chưa tồn tại.
node apps/ai-pilot/server.mjs init-empty
export STARTUPBOT_PILOT_CATALOG=/path/to/private-pilot/pricing.json
cp apps/ai-pilot/catalog.example.json "$STARTUPBOT_PILOT_CATALOG"
node apps/ai-pilot/server.mjs issue-token IMMUTABLE_STARTUPBOT_ACCOUNT_ID
node apps/ai-pilot/server.mjs serve
```

### Khôi phục gateway một máy (POSIX)

`STARTUPBOT_PILOT_AUTHORITY/live.sqlite` là sổ gốc duy nhất. Đặt thư mục 0700 này trên vùng lưu trữ bền vững, độc lập với mọi thao tác rollback và snapshot ứng dụng. Chỉ một tài khoản dịch vụ được truy cập. Phải có khóa SQLite và fsync cục bộ đáng tin cậy. Không dùng NFS, không sao chép hay khôi phục thư mục này từ backup, không khởi chạy binary cũ hoặc worker khác. Code không tự xác minh được ranh giới lưu trữ đó.

`STARTUPBOT_PILOT_DB` nay là bản xuất riêng tư sau khi dừng sạch. Bản xuất có thể chứa dữ liệu cũ trong khi gateway hoạt động. Bảo vệ như dữ liệu gốc, không phục vụ từ bản xuất, áp dụng chính sách hủy bản cũ và backup. Dừng gateway bằng SIGTERM và đợi tiến trình thoát thành công trước mỗi lệnh quản trị. Không chạy CLI đồng thời với gateway.

- Nếu bản xuất bị mất hoặc quay về quá khứ, giữ nguyên hiện trạng để điều tra, đặt `STARTUPBOT_PILOT_DB` tới tệp mới chưa tồn tại rồi chạy `node apps/ai-pilot/server.mjs restore-new`.
- Nếu tiến trình chết bất thường, cô lập lưu lượng, xác nhận tiến trình cũ đã dừng và giữ nguyên cả WAL trên ổ gốc. Chọn tệp xuất mới như trên và chạy `node apps/ai-pilot/server.mjs recover-interrupted`. Lệnh chỉ mở lại SQLite gốc, kiểm tra toàn vẹn và xuất dữ liệu. Không tự gửi lại yêu cầu nhà cung cấp.
- Giữ nguyên đường dẫn mới cho mọi lệnh tiếp theo. Chạy `budget-status`, đối chiếu giao dịch đang giữ và yêu cầu bên ngoài chưa rõ kết quả trước khi mở lại dịch vụ. Không xóa tệp active để ép chạy. Nếu mất ổ gốc, nghi ngờ rollback ổ gốc hoặc cần nhập pilot cũ, dừng triển khai để đối chiếu độc lập. Không có lệnh tin cậy tự động cho dữ liệu cũ.

Để khách vào ví bằng tài khoản StartupBot, đặt `STARTUPBOT_PILOT_ACCOUNT_ORIGIN` thành origin control plane đã chọn và chạy `node apps/ai-pilot/server.mjs invite ACCOUNT_ID EMAIL`. Khách nhập email trong ví và xác nhận OTP. Gateway kiểm ID bất biến bằng phiên đã ký qua `/v1/me` trước khi tạo phiên ví 8 giờ. Các thiết bị dùng chung số dư của cùng ID. `revoke-token ACCOUNT_ID` thu hồi lời mời, phiên ví và mã engine.

Với fixture ngoại tuyến, cấp token bằng ID tài khoản đã xác minh từ control plane. Cấp lại với cùng ID thay mã cũ, giữ sổ cái và thu hồi mã engine. Gửi mã riêng cho đúng người thử. Ví mở ở `http://127.0.0.1:8537`. Bản build nội bộ có thể đặt `VITE_STARTUPBOT_AI_PILOT=sandbox` để hiện đường vào ví trong Cài đặt → Tài khoản. Bản mặc định ẩn đường này.

Trong ví, khách xem riêng phần còn trong gói, credit mua thêm, ngày hết kỳ, đơn chờ và lịch sử dùng. Để nối vào bot, cấp mã engine từ ví rồi thêm endpoint tương thích OpenAI `http://127.0.0.1:8537/v1` trong **máy chủ StartupBot cá nhân**. Chat, tác vụ và helper dùng endpoint đó tính cho chủ mã. Mã engine chỉ gọi inference và đọc catalog. Trên Team Cloud, engine từ chối lưu mã pilot cá nhân. Người thử dùng giao diện ví theo đăng nhập khi dùng chung máy.

## Startup AI Plan trên máy tính và trình duyệt

Trong **Cài đặt → Gói và thanh toán**, khách có thể so sánh sáu giá tháng và xem gói hiện tại ngay trong ứng dụng. Chọn mua, đổi gói, quản lý gia hạn, xem hóa đơn hoặc mua credit mới mở trang tương ứng trên `https://app.startupbot.ai/billing`. Lựa chọn này chưa tạo đơn. Khi trở lại ứng dụng, quyền sử dụng được đọc lại từ máy chủ.

Bản production dùng `VITE_STARTUPBOT_AI_BILLING_ORIGIN=https://app.startupbot.ai`. Đặt biến này thành chuỗi rỗng để ẩn tính năng. Bản sandbox, tài khoản nhóm, máy ghép nối và trang Cloud không có lối mua cá nhân. Cấu hình này độc lập với cổng nhận thanh toán và cấu hình iOS, Android.

Trên desktop, tài khoản đã xác thực nhận mã dùng một lần có hiệu lực 60 giây. Trang thanh toán dùng phiên riêng tối đa 10 phút cho đúng lựa chọn và kiểm tra lại tài khoản trước khi gửi đơn. Nếu trình duyệt đang dùng tài khoản khác, hãy quay lại ứng dụng và kiểm tra tài khoản trước khi tiếp tục. Không ghi mã hoặc liên kết chuyển tiếp vào nhật ký. Trên web, khách dùng phiên hiện tại. Bấm lại đúng gói để mở đơn đang chờ thanh toán.

## Đổi giá

Chỉnh bản sao của `catalog.example.json` rồi thay tệp nguyên tử. Dịch vụ đọc lại catalog trên mỗi request. Tăng `version` khi thay báo giá. Mỗi dòng có `amountMinor` là đơn vị tiền nhỏ nhất của Stripe và `creditMicros` là phần triệu USD chi phí inference. Với USD, `900` là 9 USD. Ví dụ năm cấp toàn bộ allowance một lần cho năm đã thanh toán. Credit mua thêm giữ sang kỳ sau. Đổi giá chỉ ảnh hưởng checkout mới. Giá, tiền tệ và quyền sử dụng cho đơn đang chờ và các kỳ gia hạn của thuê bao cũ theo snapshot của đơn ban đầu. Khách có thể tắt gia hạn trong ví.

## Đối soát sandbox

Cấu hình `STRIPE_TEST_KEY` (test secret hoặc restricted test key có quyền tương ứng), `STRIPE_TEST_WEBHOOK_SECRET`, `OPENROUTER_PILOT_MANAGEMENT_KEY` của workspace pilot riêng, `STARTUPBOT_PILOT_ENCRYPTION_KEY` (32 byte ngẫu nhiên mã hóa base64). Giữ nguyên khóa mã hóa giữa các lần khởi động và sao lưu riêng. Chuyển webhook sandbox đến `/stripe/webhook` bằng Stripe CLI `listen --forward-to http://127.0.0.1:8537/stripe/webhook`. Các sự kiện gồm checkout hoàn tất/hết hạn, invoice đã trả, charge hoàn tiền và mở, cập nhật và đóng tranh chấp (`charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`), hoàn lại tiền tranh chấp (`charge.dispute.funds_reinstated`), và cập nhật/xóa thuê bao (`customer.subscription.updated`, `customer.subscription.deleted`). Redirect chỉ mở lại ví. Sổ cái đọc lại đối tượng sandbox, đối chiếu đơn và tiền rồi mới cấp quyền. Gia hạn thất bại không mở thêm kỳ. Hết kỳ sẽ tự hết allowance. Khi Stripe đang thu lại một kỳ gia hạn thất bại, khách vẫn có thể tắt gia hạn và chỉ mua được thuê bao thay thế sau khi Stripe xác nhận thuê bao cũ đã chấm dứt và phần trong gói đã hết kỳ. Khoản hoàn từng phần dựa trên số hoàn tích lũy. Tranh chấp giữ lại phần credit tương ứng số tiền bị tranh chấp. Khi Stripe xác nhận thắng tranh chấp, kể cả khi chuyển từ `lost` sang `won`, ví trả lại phần này và vẫn trừ khoản đã hoàn tiền. Nếu thông báo thắng đến trước khi cấp tín dụng, ví vẫn giữ phần tranh chấp và trả HTTP 503 để Stripe gửi lại. Nếu số tiền, loại tiền hoặc chủ đơn không khớp, ví giữ nguyên khoản này và trả HTTP 409. Khi hết lượt gửi lại, cần đối soát và gửi lại sự kiện từ Stripe sau khi xử lý sai lệch.

Trước khi gọi OpenRouter, ví giữ trước chi phí tối đa của request text, bao gồm schema tool và output. Hạn mức routing tính theo USD trên một triệu token. Dịch vụ dùng phản hồi hoàn chỉnh từ OpenRouter trước khi trả JSON hoặc SSE cho client. Nếu mất kết quả, request còn ở trạng thái chờ đối soát sau khi khởi động lại. Không phát lại một request chưa rõ kết quả.

- `reconcile ACCOUNT REQUEST [GENERATION]` đọc cost bằng khóa riêng của user. Với request mất ID, quản trị viên đối chiếu Activity theo key và thời điểm trước khi gắn ID.
- Nếu gateway dừng trong lúc cấp khóa, sổ cái mới lưu dấu xác nhận yêu cầu suy luận còn chờ gửi. Sau 5 phút, lần đọc ví, truy cập mobile, gửi yêu cầu mới hoặc chạy `reconcile ACCOUNT REQUEST` có thể hoàn khoản giữ này. Yêu cầu cũ thiếu dấu xác nhận hoặc đã qua bước gửi vẫn cần đối chiếu với nhà cung cấp. Trạng thái cấp khóa `provisioning` cần kiểm tra riêng vì nhà cung cấp có thể đã tạo khóa trước khi gateway nhận kết quả.
- `revoke-token ACCOUNT` vô hiệu hóa cả mã ví và mã engine. Để thu hồi upstream, vô hiệu hóa khóa theo `users.keyHash` trong workspace OpenRouter pilot. Nếu cấp khóa dở dang, tìm đúng tên ngẫu nhiên `users.keyName`, vô hiệu hóa khóa trùng/treo và chỉ sau khi xác minh mới đặt lại trạng thái cấp khóa.
- `keyLimitUsd` là trần chi phí vòng đời riêng cho mỗi khóa tại lúc cấp. Quản trị viên có thể tăng theo hash khi thử nhiều kỳ. Theo dõi số dư quỹ OpenRouter độc lập với số dư của khách.
- Trước khi quyết định bán, đối soát một hóa đơn sandbox, một top-up, một lần hủy/hoàn và một generation thực với nhà cung cấp. Pilot không tự nạp thẻ. Sai khác invoice, checkout không rõ trạng thái quá thời hạn idempotency và chi phí chưa xác định cần quản trị đối soát.

Kiểm thử không ra mạng nhà cung cấp bằng `pnpm exec vitest run scripts/testing/ai-pilot.test.mjs`.

## Chat Mobile trong môi trường thử

Gateway phục vụ giao diện tài khoản tại `/mobile` khi quản trị cấu hình một HTTPS origin riêng qua `STARTUPBOT_MOBILE_ORIGIN` và issuer qua `STARTUPBOT_PILOT_ACCOUNT_ORIGIN`. Gateway vẫn bind loopback. Trên origin chuyên dụng, reverse proxy `/mobile` và `/mobile/*` cho trình duyệt và đăng nhập email. App iOS/Android cần thêm `/.well-known/openmausbot/environment`, `/api/bots`, `/api/bots/*`, `/api/threads/*`, `/api/events`, `/api/instances` và `/api/auth/logout`. Tắt buffering cho stream. Giữ riêng ví, engine và webhook. Cookie phiên Mobile chỉ chứa giá trị ngẫu nhiên, khác bearer của issuer. DB lưu hash và bearer mã hóa bằng secret phiên ở trình duyệt. Cookie là Secure, HttpOnly, host-only, SameSite=Strict. Các request ghi từ trình duyệt cần JSON và đúng Origin. App native lưu bearer riêng trong Keychain/Keystore, giới hạn bearer ở HTTPS origin đã đăng nhập và dùng màn hình chat Companion hiện có. Gateway xác minh bearer qua issuer mỗi request. Issuer được cố định vào DB sau lần bật đầu tiên. Chỉ gắn vào ledger đã thuộc cùng issuer. Kiểm tra bản sao lưu trước khi bật.

Mỗi tệp SQLite của pilot dùng một tiến trình gateway. Tiến trình giữ tín hiệu hủy của các lượt native đang chạy. Khi nhận lệnh dừng, gateway ghi yêu cầu vào SQLite trước khi trả lời điện thoại. Sau khi khởi động lại, gateway khôi phục các lượt đã được yêu cầu dừng và giữ khoản chi phí chưa xác định để đối soát. Triển khai nhiều tiến trình dùng chung một tệp cần thêm cơ chế chuyển lệnh dừng đến tiến trình sở hữu lượt.

App native yêu cầu xem câu trả lời đang sinh qua `/api/events?mobileStream=1`. Gateway giữ phần văn bản tạm trong RAM đến khi lượt kết thúc (tối đa 128 KiB/lượt). Khi có thêm văn bản, gateway xác minh lại phiên với issuer trước khi gửi phần mới. Nhịp kiểm tra là 750 ms cho mỗi kết nối đang nhận token. Khi mở lại kết nối, app tải lại hội thoại rồi nhận phần đang viết của lượt còn chạy. Nội dung hoàn tất được đọc từ lịch sử đã lưu. Phiên bản app cũ tiếp tục nhận thông báo tải lại hội thoại.



Catalog ví cần thêm đối tượng ví dụ bên dưới. Đây là số cho fixture, không phải ngân sách đã duyệt. Chi phí tính bằng phần triệu USD. Thiếu chính sách thì Mobile từ chối inference. Khi gateway bật Mobile, cả đường engine cũ cũng phải có cùng ngân sách. Credit từ payment sandbox/lời mời thử và entitlement của người dùng vẫn độc lập với trần chung. Mặc định đăng ký email mới không tự cấp credit. Có thể chủ động cấp hạn mức thử một lần cho cohort nhỏ bằng cách thêm `"mobileTrial":{"creditMicros":30000,"days":2,"maxAccounts":10}` vào catalog đã bật giới hạn. Ví dụ này cấp tối đa $0,30 danh nghĩa cho toàn cohort. Cấp ở lần gửi đầu tiên của tài khoản đã xác minh, cùng một giao dịch kiểm số chỗ còn lại. Bỏ trường này sẽ dừng cấp mới. Các khoản đã cấp vẫn hết hạn theo ngày ghi trên sổ. Dùng một gateway/ledger với volume bảo vệ và bản sao lưu mã hóa, giới hạn dung lượng, quota email và prepaid workspace có giới hạn nạp riêng. Không dùng nhiều bản sao ledger cho cùng ngân sách.

```json
{"managedLimits":{"enabled":false,"dailyMicros":1000000,"monthlyMicros":2000000,"requestsPerMinute":10,"concurrent":2}}
```

Chuyển `enabled` khi đã cấp ngân sách thử. Thay catalog nguyên tử sẽ ngừng nhận lượt mới ngay. Request đã gửi có thể vẫn tính phí. Sổ cái giữ chi phí chưa rõ qua restart và qua ranh giới ngày/tháng UTC; timeout giải phóng slot chạy riêng. Đối soát qua CLI như phần trên. Lệnh `revoke-token ACCOUNT` cũng đình chỉ admission managed AI. `resume-managed ACCOUNT` mở lại admission cho tài khoản đủ entitlement; các token ví/engine đã thu hồi không được phục hồi. Phiên tài khoản trên điện thoại do control plane quản lý; đăng xuất hủy ngay phiên Mobile và yêu cầu issuer thu hồi bearer. Ngừng inference riêng không xóa lịch sử.

Mỗi lần gửi chỉ dùng một lần inference text, tối đa tám cặp lịch sử gần nhất trong ngân sách byte; không import dữ liệu từ máy tính. Hội thoại được lưu trên gateway khi người dùng xác nhận. Giới hạn 50 hội thoại, mỗi hội thoại 80 lượt, tải 12 lượt gần nhất và mở tin cũ theo cursor. Người dùng có thể xóa từng hội thoại; backup cần thời hạn lưu riêng trước beta. Lịch sử không tự xóa sổ kế toán các lượt dùng. Hai skill chiến dịch/outreach đọc phần hướng dẫn văn bản cố định từ catalog trong cùng checkout; khi đóng gói gateway cần giữ hai thư mục nguồn và NOTICE/LICENSE đi kèm. Danh sách máy chỉ đọc từ registry theo tài khoản và không cấp quyền thao tác. Đường này chưa có quy trình xóa toàn bộ tài khoản/control-plane identity hay payment production.

Dùng `pnpm exec vitest run scripts/testing/mobile-standalone.test.mjs scripts/testing/ai-pilot.test.mjs` và `node scripts/testing/mobile-chat-load.mjs` với DB tạm, OTP/provider giả. Số đo local không bao gồm độ trễ mail, D1 từ xa hoặc upstream thật. Reverse proxy OTP hiện dùng chung IP egress nên giới hạn đăng ký tập thể thấp. Trước beta cần chứng minh lưu lượng đăng nhập qua issuer đáp ứng nhu cầu; không tin header IP do client gửi.

Rollback bằng cách tắt admission, gỡ route thử khỏi proxy và điểm vào native, đợi request đang chạy, sao lưu ledger kèm WAL nhất quán bằng SQLite Backup API. Khi rollback binary, giữ schema bổ sung và đối soát các hold. Bản gateway cũ chưa hiểu global cap/suspension nên phải khóa inference tại ingress đến khi kiểm soát chi phí tương đương được phục hồi.

## Danh mục engine cho chat độc lập

### Phiên bản 2

Native đọc `GET /api/mobile-providers/v2`. Web đọc `GET /mobile/providers/v2`.
Giữ riêng kết quả theo tài khoản, phiên và kết nối. Bỏ phản hồi đến muộn sau khi
đổi phiên. Mỗi engine có `instanceId`, `driverKind`, `displayName` và `execution`.
Mỗi tuyến có `routeId` ổn định trong một instance. Đó là vị trí kết nối,
không xác nhận danh tính khóa. Khi thay kết nối phải đọc lại và xác nhận lại.
Trong từng tuyến, hiển thị riêng `provider`, `payer`, `auth`, `credentialScope`,
`capabilities`, `defaultModel` và `models` cùng giới hạn. Hai engine có thể
trùng tên model. Không ghép model của tuyến này với nguồn tiền của tuyến khác.

Danh mục v2 có tối đa 64 instance và 64 tuyến mỗi instance. Mỗi tuyến có tối đa
128 model, riêng tuyến OpenRouter OAuth cá nhân nhận tối đa 8.192 model.
Tuyến cá nhân chưa kết nối trả về danh sách rỗng và `defaultModel` bằng null.
Web đọc `GET /mobile/provider/models` để tìm theo mã, xem giá và chọn model.
Các mục chỉ chạy theo lô hoặc thiếu giá dùng được vẫn hiện và bị khóa trong chat.
Danh mục riêng được lấy từ `/models/user` và lưu trong bộ nhớ tối đa 60 giây.
Khi gửi, web đính kèm `model` và `modelQuote`. Máy chủ đối chiếu phiên, kết nối,
mã model, trần giá và giới hạn đầu ra. Thiếu xác nhận hợp lệ sẽ chặn lựa chọn
mở rộng. Client cũ vẫn dùng được danh mục tĩnh với các trần giá đã có.
Chuyển về ví yêu cầu model hiện tại có trong gói và người dùng xác nhận.

Nhãn dài tối đa 256 đơn vị UTF-16. Máy chủ từ chối mã trùng nhau
sau chuẩn hóa NFC để tránh nhập nhằng trên iOS, nhưng giữ nguyên mã gốc
khi trả về và khi đối chiếu lựa chọn.

Hai trần giá là số JSON dương, hữu hạn. Tuyến cá nhân chấp nhận cả giá bằng 0. Để iOS đọc đúng bằng
`Decimal`, số mũ cơ số 10 sau khi chuyển phần định trị thành số nguyên
phải nằm trong khoảng từ −128 đến 127. Ví dụ `1e-128` đọc được,
`1.1e-128` bị từ chối vì cần biểu diễn thành `11e-129`. Máy chủ không
làm tròn để ép giá vào khoảng này. Đây là giới hạn định dạng. Chính sách
OpenRouter hiện vẫn kiểm tra trần 100 USD trên một triệu token trong
catalog. Mỗi nhà cung cấp cần chứng cứ giá và chính sách riêng.

Danh mục native v1 và v2 tiếp tục trả danh sách ví để tương thích. Với OAuth
OpenRouter đã bật, app có thể dùng riêng `POST /api/mobile-openrouter` trong
phiên hiện tại. Các thao tác `status`, `start`, `complete`, `disconnect` và `models`
đều yêu cầu đúng tài khoản. Chuyển tiếp cả `GET /mobile/openrouter-return`
trên cùng tên miền HTTPS. Bỏ chuỗi truy vấn callback khỏi nhật ký proxy.
Trình duyệt trả mã một lần về `startupbot-openrouter://oauth/complete`.
Ứng dụng đối chiếu state và chỉ gửi mã cho gateway đã mở phiên. Khóa cá nhân
không đi qua ứng dụng.

`ask` cần đồng ý lưu hội thoại mới, mã yêu cầu riêng, phiên bản lịch sử hiện
tại, `provider=openrouter`, `payer=personal`, model và báo giá của phiên đó.
Mỗi câu hỏi mở một hội thoại mới. Mô hình chỉ nhận câu hỏi hiện tại và chỉ dẫn
của hệ thống. Không gửi lại tự động nếu kết quả chưa rõ. Chi phí và khoản tạm
giữ tính bằng phần triệu USD. Khi chi phí là null, khoản tạm giữ chưa đối soát.

Web có thêm OAuth cá nhân khi được bật. `reviewWallet` nhắc kiểm tra nguồn tiền,
`connect` nhắc kết nối và `reviewConnection` nhắc kiểm tra kết nối hiện tại.
`selection=reviewRequired` cho phép xem xét lựa chọn trước khi xin xác nhận.
`selection=unavailable` yêu cầu dừng hoặc hoàn tất kết nối trước khi chọn.
Mọi lượt vẫn cần kiểm tra khi gửi. Khi tạm dừng chat hay thiếu cấu hình, `action` là null. Không suy ra đủ tiền,
khóa còn hiệu lực hoặc lượt sẽ được nhận từ trạng thái cấu hình. Không có nút
chạy CLI hay ACP độc lập. Máy đã ghép dùng runtime và danh mục riêng của máy đó.

Máy chủ tạo danh mục mới trong phiên đã xác minh. Adapter phía máy chủ
khai báo các tổ hợp nhà cung cấp, nguồn tiền, phạm vi kết nối và cách xác thực.
Hàm nội bộ `review` chỉ tra cứu đúng tài khoản, instance, driver, tuyến,
khả năng và model trong bản danh mục đó. Hàm không nhận URL hay khóa từ
ứng dụng, không tự chọn thay thế, không báo giá, giữ tiền hoặc gửi yêu cầu.
Đọc lại danh mục khi trạng thái thay đổi. Kết quả xem xét cũ không cấp quyền
thực thi. Hai driver giả trong kiểm thử không được đăng ký ở máy chủ.

API này chỉ đọc. Khi thiếu phiên bản, tuyến hoặc khả năng, yêu cầu chọn lại.
Không tự đổi engine, model hoặc nguồn tiền. Mỗi adapter mới phải kiểm lựa chọn
và chính sách lúc nhận lượt, lưu theo lượt và từ chối retry khác lựa chọn trước
khi được đăng ký. Danh mục không cấp quyền gửi hay tự bật adapter OpenAI.

### Phiên bản 1

Chuyển tiếp thêm `GET /api/mobile-providers` cho app native và `GET /mobile/providers` cho web. Cả hai yêu cầu phiên hiện tại đã xác minh với issuer. Phản hồi có `version: 1`, `account` và `engines`. Khi đổi tài khoản hoặc phiên, bỏ kết quả cũ. Nếu gateway cũ trả 404, tiếp tục luồng hiện có qua `/api/instances` hoặc `/mobile/threads`.

Mỗi engine có `instanceId`, `driverKind`, nơi chạy `execution`, danh sách `capabilities`, `defaultModel`, `models` và `routes`. Hiện chỉ có `startupbot-text` chạy chat văn bản tại gateway qua OpenRouter. Tên model như `openai/gpt-4.1-mini` không chứng minh có kết nối trực tiếp tới OpenAI. Mỗi model công bố số token đầu ra tối đa và trần giá đầu vào, đầu ra tính bằng USD trên một triệu token. Không suy ra hỗ trợ công cụ, tệp, lịch tự động hay engine trên máy tính từ quyền chat văn bản.

Mỗi route giữ giá trị `provider` của giao thức gửi hiện tại. `payer` cho biết nguồn chi phí và `credentialScope` cho biết phạm vi kết nối.

- `managed` dùng ví tài khoản. Trạng thái `paused` khi thiếu hoặc tắt ngân sách chung, `unconfigured` khi thiếu cấu hình khóa, `configured` khi có cấu hình cục bộ.
- `openrouter` dùng kết nối cá nhân của phiên web, chỉ xuất hiện khi bật OAuth. Trạng thái là `connectionRequired` hoặc `connected`. Đăng nhập cùng email trên điện thoại không chuyển kết nối từ trình duyệt.

Danh mục chỉ mô tả cấu hình cho chat mới. Việc đọc danh mục không cấp credit, tạo khóa, đổi bên trả phí hay gọi model. Mỗi lần gửi vẫn kiểm tra ràng buộc hội thoại, quyền, ngân sách và hạn mức. Trạng thái cấu hình không xác nhận số dư hay kết nối thực tế. Giữ nguyên lựa chọn khi gặp engine hoặc route chưa hỗ trợ và yêu cầu người dùng quyết định trước khi đổi bên trả phí.

## OpenRouter của người dùng

Đặt `STARTUPBOT_MOBILE_OPENROUTER_OAUTH=1` trong môi trường thử để hiện mục Nhà cung cấp AI. Mỗi phiên cần người dùng tự chọn kết nối. Gateway dùng callback cố định `/mobile/callback`, state một lần, S256, xác minh phiên và kiểm tra hạn mức còn dương qua API thông tin khóa. Cấu hình reverse proxy phải bỏ toàn bộ query string khỏi access log của callback. Trang callback bỏ mã khỏi URL trước khi xử lý. Không bật trên origin chứa script hoặc analytics bên thứ ba.

Khóa được mã hóa riêng cho phiên và bị xóa khỏi gateway khi ngắt kết nối hoặc dọn phiên hết hạn. Người dùng có thể thu hồi khóa tại OpenRouter theo đường dẫn trong UI, kể cả khi exchange hỏng sau khi nhà cung cấp đã cấp khóa. Hội thoại dùng BYOK được gắn với hash của khóa đã chọn. Đổi payer hoặc dùng khóa khác trên một thiết bị khác cần hội thoại mới. Không chuyển hội thoại dùng khóa cá nhân sang ví StartupBot khi thiếu key hoặc hết credit. Chi phí BYOK được ghi vào bảng riêng; một account được giữ trước tối đa $0,25/ngày và 10 lượt/phút trên đường này. Khi chưa rõ chi phí, toàn bộ dự phòng tiếp tục tính vào hạn mức của tài khoản tại nhà cung cấp đó, kể cả khi đổi khóa, đăng xuất, khởi động lại hoặc qua ngày UTC. Màn hình chi phí tách khoản còn giữ từ các ngày trước. Giảm thiểu khiếu nại bằng cách thử một kết nối thực có hạn mức, đối chiếu Activity rồi thu hồi key trước beta. Xem [hướng dẫn PKCE chính thức](https://openrouter.ai/docs/guides/overview/auth/oauth) và [điều khoản dịch vụ](https://openrouter.ai/terms).

### Nâng cấp sổ BYOK

Dừng nhận lượt mới trên mọi gateway, chờ các lượt đang chạy kết thúc và sao lưu SQLite nhất quán bằng Backup API. Không chạy lẫn hai phiên bản. Bản cũ ghi theo thứ tự cột và bỏ qua dự phòng từ ngày trước. Khi khởi động, gateway nâng cấp trong một giao dịch, gắn `openrouter` cho dữ liệu cũ và giữ nguyên số đã quyết toán. Mỗi lượt mới lưu chính sách model tại lúc giữ tiền. Chính sách lịch sử không có bằng chứng được để trống. Mỗi phiên vẫn chỉ có một kết nối cá nhân. Chưa bật nhà cung cấp khác.

Mã lượt gửi thuộc về một nguồn thanh toán trong phạm vi tài khoản. Xóa lịch sử không giải phóng mã trong sổ. Gateway kiểm tra cả hai sổ trước khi nhận lượt mobile và kiểm tra lại trong giao dịch giữ tiền, kể cả khi gửi qua `/v1/chat/completions`. Nếu có bằng chứng chưa gửi hoặc nhà cung cấp từ chối và cho phép thử lại, giữ nguyên mã, nguồn thanh toán và nội dung theo quy tắc của nguồn đó. Không chuyển khoản chưa rõ sang ví khác.

Trước khi mở lại, kiểm tra trên bản sao số tài khoản có khoản chưa rõ và tổng dự phòng theo từng tài khoản. Truy vấn sau chạy được cả trước nâng cấp khi chỉ có OpenRouter. Giá trị tính bằng phần triệu USD.

```sql
SELECT count(*) AS accounts, coalesce(sum(held),0) AS pending,
       coalesce(sum(held >= 250000),0) AS at_limit
FROM (SELECT owner, sum(reserved) AS held FROM mobile_byok_usage WHERE cost IS NULL GROUP BY owner);
```

Khoản chưa rõ từ trước nâng cấp cũng được tính. Một tài khoản có thể bị chặn vô thời hạn nếu tổng dự phòng đạt 250000, hoặc nếu cộng lượt mới và phí đã ghi trong ngày vượt mức này. Đây là hạn mức nội bộ. Không trừ lại ví StartupBot. Với từng khoản, đối chiếu tài khoản, nhà cung cấp, định danh khóa, thời điểm và generation với Activity của chủ khóa. Giữ nguyên khoản chưa xác minh, kể cả khi không có generation. Không gửi lại để dò kết quả. Lệnh `reconcile` của ví managed không xử lý BYOK. Chưa có lệnh quản trị để quyết toán BYOK thủ công. Nếu còn khoản cần xử lý, chuẩn bị quy trình đối soát có bằng chứng và dấu vết kiểm tra trước khi mở cho nhóm bị ảnh hưởng.

Nếu nâng cấp lỗi, dừng mọi gateway và kiểm tra bản sao. Chỉ khôi phục bản trước nâng cấp cùng phần mềm cũ khi chưa nhận giao dịch mới và vẫn khóa gửi BYOK. Sau khi có ghi mới, giữ nguyên sổ và sửa tiến trên schema đã nâng cấp để tránh mất biên nhận. Không tự xóa khoản tạm giữ.

### Đối soát phí OpenRouter

Theo [Usage Accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting), Chat Completions trả usage mặc định, nhưng ví dụ stream không có cờ `is_byok`. Gateway lưu generation và số thập phân gốc đã chuẩn hóa ngay khi nhận frame, kể cả khi kết nối đóng trước thông báo kết thúc. Nếu các frame mâu thuẫn về phí hoặc generation, sổ giữ khoản dự phòng để kiểm tra. Khi metadata báo phí khác, cả hai cách đối soát đều giữ dự phòng. Khi stream kết thúc và câu trả lời đã lưu nhưng phí còn chờ, gateway thử đọc metadata của generation một lần ở nền nếu đủ điều kiện. Gateway đợi một giây, kiểm tra issuer trước và sau truy vấn, giới hạn bốn lượt nền đồng thời mỗi gateway, tối đa 15 giây mỗi yêu cầu mạng và 64 KiB cho phản hồi metadata. Trả lời chat không chờ đối soát. Không gửi lại prompt. Nếu gateway bận, khởi động lại, stream bị ngắt hoặc chưa có bằng chứng, khoản giữ vẫn còn và người dùng có thể kiểm tra lại khi đủ điều kiện.

Mỗi lượt chỉ có một truy vấn metadata đang chạy trên tất cả gateway dùng chung sổ. Khi nhà cung cấp báo dùng khóa phía sau, gateway ghi ngay dấu chặn trước khi liên lạc lại với issuer. Chỉ quyết toán sau khi xác minh lại issuer và phiên. Nếu tiến trình dừng khi đang xác minh issuer sau khi nhận đủ bằng chứng, có thể kiểm tra lại sau 60 giây. Nếu tiến trình chết giữa stream hoặc lúc đọc metadata, không tự suy đoán phần bằng chứng còn thiếu. Các hàng có `streamEvidence` là `streaming` hoặc `conflict`, hay `reviewToken` còn tồn tại nhưng `reviewUntil` trống sau khi mọi gateway đã dừng, cần quản trị viên kiểm tra. Không tự xóa dấu chặn theo tuổi của khoản giữ.

#### Kiểm tra thủ công trong phiên web

Trong phần chi phí, chọn **Đối soát phí OpenRouter** bên cạnh lượt cần kiểm tra. Số tiền trên nút là dự phòng. Khi xác minh thành công, ứng dụng hiển thị phí và tải lại hạn mức. Thao tác chỉ đọc metadata từ nhà cung cấp, không gửi lại tin nhắn. Đối soát trước khi ngắt kết nối, thay khóa hoặc đăng xuất nếu có thể.

`POST /mobile/provider/reconcile` nhận `account`, `id` và trường phiên bản lịch sử tùy chọn của web. Gateway tự tra generation đã ghi từ stream, chỉ dùng khóa gốc trong phiên cấp lượt đó. Sau khi đọc [metadata OpenRouter](https://openrouter.ai/docs/api/api-reference/generations/get-generation), gateway kiểm lại issuer, phiên và khóa, rồi ghi phí một lần trong giao dịch SQLite. Sổ giữ nguyên dự phòng ban đầu, thêm nguồn, thời điểm và mã băm bằng chứng. Gọi lại cùng lượt đã đối soát trả biên nhận cũ khi phiên và liên kết còn hợp lệ. Tuyến này không xử lý ví managed.

Phạm vi tự động giới hạn ở kết quả stream đã kết thúc bình thường hoặc chạm giới hạn độ dài, không bị hủy, có số token hợp lệ và `total_cost` dương bằng USD. Gateway làm tròn lên micro-USD theo cùng quy tắc với phí trên stream. Chỉ chấp nhận khi `external_user` khớp mã băm tài khoản đã gửi và `model` trùng tên đã đặt. OpenRouter cho phép thiếu định danh người dùng và có thể trả tên model thực tế khác bí danh. Các trường hợp này, phí bằng không, generation thiếu hoặc trùng, lỗi mạng và phiên không còn hợp lệ đều cần giữ khoản chưa xác minh.

Cả stream và đối soát cần cờ `is_byok=false` từ OpenRouter để xác nhận phí. Cờ này chỉ [khóa riêng ở nhà cung cấp phía sau OpenRouter](https://openrouter.ai/pricing). Khi cờ là true, phí trên OpenRouter có thể chưa bao gồm hóa đơn bên ngoài. Gateway giữ dự phòng, ghi nhận cờ này khi thấy trên lượt chưa quyết toán và không tự cộng `upstream_inference_cost`. Khi stream thiếu cờ, chỉ metadata đủ bằng chứng mới có thể quyết toán. Hạn mức nội bộ không bảo đảm chặn chi phí phát sinh bên ngoài. Cần kiểm tra riêng các tài khoản dùng khóa phía sau trước khi mở.

Gateway đọc số thập phân gốc trong JSON và làm tròn lên một lần. Không tính lại các khoản đã ghi. Nếu generation đã được sử dụng ở sổ OpenRouter hoặc ví managed, giao dịch mới giữ nguyên dự phòng để kiểm tra. Khi tải lại hạn mức lỗi, biên nhận thành công vẫn hiện và số dư cũ được ẩn.

Bằng chứng phiên chỉ được lưu cho lượt mới. Không suy đoán phiên của dữ liệu cũ từ email hoặc khóa hiện tại. Khi thiếu bằng chứng, cần quy trình quản trị riêng để đối chiếu với [Activity](https://openrouter.ai/blog/announcements/activity-dashboard/) và lưu vết quyết định. Chưa có cơ chế giải phóng những khoản này. Không khôi phục khóa từ bản sao lưu hay yêu cầu người dùng gửi khóa.

## Theo dõi ngân sách

`node apps/ai-pilot/server.mjs budget-status` đọc cùng DB và catalog, in tổng exposure theo ngày/tháng UTC, số lượt chưa đối soát, thời điểm hold cũ nhất và mức cảnh báo. Tất cả số tiền là micro-USD. Trên 80% nên kiểm tra ledger và hạn mức workspace; từ 95% nên tạm dừng nhận lượt mới nếu chưa phê duyệt thêm ngân sách. Chỉ sửa credit sau khi xác minh hóa đơn/generation. Không đưa transcript, email hoặc khóa vào metric.

Khi nâng cấp ledger lớn, lần mở đầu tiên dựng tổng quyết toán theo ngày trong một transaction. Dự trù cửa sổ bảo trì cho bước backfill theo kích thước DB. Trigger SQLite cập nhật cả khi công cụ cũ quyết toán một hold. Dự phòng chưa rõ chi phí tiếp tục tính vào cả hai trần. Dùng `node scripts/testing/mobile-cost-simulation.mjs` để tái tính các giả định kinh doanh trong báo cáo founder.

## Kiểm soát phiên và hạn mức Mobile

Catalog cũ tiếp tục dùng `model`, `maxOutput`, `maxPromptUsdPerMillion` và `maxOutputUsdPerMillion` ở cấp gốc. Để người dùng chọn thêm mô hình, khai báo `mobileModels` là mảng có tối đa 31 mục. Mỗi mục cần cả bốn trường trên. Ví dụ cấu trúc: `{"model":"vendor/model-id","maxOutput":512,"maxPromptUsdPerMillion":0.5,"maxOutputUsdPerMillion":2}`. Hai mức giá là trần USD trên một triệu token mà gateway chấp nhận. Quản trị viên xác nhận model và trần chi phí trước khi bật. Ví và khóa OpenRouter riêng dùng cùng danh sách; việc chọn mô hình giữ nguyên nguồn thanh toán.

Khi đề nghị chuyển sang ví, gateway gắn xác nhận với khóa của hội thoại, mô hình đã chọn, mô hình yêu cầu và các trần giá, đầu ra. Nếu thông tin thay đổi hoặc thẻ cũ thiếu bằng chứng, hãy hủy thẻ rồi yêu cầu lại. Dừng toàn bộ worker cũ và đợi các yêu cầu đang chạy kết thúc trước khi nâng cấp. Giữ OpenRouter cá nhân đóng cho đến khi có quy trình đối soát đã kiểm chứng.

Ứng dụng lưu mô hình theo tài khoản và cuộc trò chuyện. Thao tác chọn trực tiếp có hiệu lực ngay. Mô hình chỉ định khi gửi chỉ thay lựa chọn đã lưu khi gateway ghi thành công câu trả lời đầy đủ hoặc giới hạn độ dài. Với hội thoại cũ chưa có lựa chọn, gateway chỉ suy ra mô hình từ lượt cũ chưa có bản ghi mô hình và có bằng chứng sử dụng ví hoặc khóa riêng. Lượt mới bị dừng hoặc gián đoạn vẫn giữ thông tin mô hình riêng cho lượt đó. Nếu chưa có bằng chứng, lượt văn bản kế tiếp dùng và lưu mặc định hiện tại. Khi một model đã ghim bị gỡ khỏi catalog, người dùng cần chọn model đang được cung cấp.

Trong catalog, đặt `managedLimits.trialPaused` thành `true` để dừng cả cấp lẫn chi credit dùng thử hiện hữu. Người có số dư trả phí đủ vẫn sử dụng được; khi mở lại, ngày hết hạn cũ vẫn áp dụng. `disabledMobileSkills` là danh sách ID ví dụ `["campaign-plan","draft-outreach"]`; gateway đọc lại ở mỗi request và kiểm trước khi gọi model. Người dùng có thể xem credit khả dụng và chi phí OpenRouter cá nhân đã ghi nhận/tạm giữ trong ngày UTC. Đây là số liệu gateway, hóa đơn nhà cung cấp là nguồn đối soát cuối.

Mỗi ID gửi gắn với một nguồn trả phí trong cùng tài khoản. Xóa lịch sử vẫn giữ sổ phí. Khi ID đã có trên sổ, đổi giữa ví và OpenRouter cá nhân trả HTTP 409, kể cả sau khi qua ngày hoặc khởi động lại. Chỉ thử lại cùng ID và nguồn khi lần trước được xác nhận có thể thử lại, với nội dung và thông tin thanh toán khớp. Không tự đổi ID để gửi lại khi chưa rõ chi phí.

Dự phòng chưa rõ từ các ngày UTC trước tiếp tục tính vào hạn mức. Khi nâng cấp, dừng nhận yêu cầu trên toàn bộ worker cũ trước khi mở lại để mọi worker cùng kiểm tra hai sổ. Sau nâng cấp, mở lại hội thoại để tải thẻ lựa chọn mới trước khi xác nhận hoặc hủy. Worker cũ vẫn có thể chấp nhận thẻ đã thay thế nên phải đợi mọi yêu cầu cũ kết thúc trước khi mở lại. Bản này không sửa các giao dịch cũ đã trùng ID.

Mục Phiên đăng nhập hiển thị phiên tài khoản do issuer xác minh. Thu hồi một phiên tác động tới bearer issuer và phiên ví liên kết. Phiên ví cũ thiếu liên kết issuer được thu hồi theo owner khi có yêu cầu thu hồi riêng; đăng xuất mọi thiết bị thu hồi phiên issuer và các phiên Mobile/ví email trên ledger này. Credential máy đã được cấp riêng cần đi qua quản lý installation. Cookie Mobile giới hạn tám giờ và người dùng xác minh lại email khi hết hạn. Tạm dừng ingress trước khi rollback sang code không hiểu cờ dừng trial hoặc không kiểm thế hệ phiên ví.

Phiên ví đăng nhập bằng email xác minh lại với issuer ở mỗi lần đọc hoặc ghi cần quyền, kể cả inference. Gateway giữ bearer issuer dưới dạng mã hóa, khóa giải mã đến từ secret của phiên ví. Lần nâng cấp yêu cầu đăng nhập email lại cho phiên ví cũ chưa có bearer mã hóa. Khi issuer gián đoạn, gateway tạm từ chối request và giữ phiên để người dùng thử lại. Thu hồi tại issuer có hiệu lực ở lần xác minh tiếp theo. Token do quản trị cấp và credential engine có cơ chế thu hồi riêng.

### Chuyển việc từ điện thoại đến máy tính

Tài khoản email OTP, sổ cái của ví và cổng OpenRouter phục vụ cả pilot mobile. Tác vụ văn bản chạy tại gateway. Khi gặp yêu cầu cần ứng dụng hoặc tệp trên máy, gateway kiểm tra máy nhận trước bước cấp ngân sách AI. Trong pilot nội bộ, áp dụng migration control-plane `0019_mobile_desktop_drafts.sql` và `0020_mobile_receiver_grants.sql` rồi đặt `STARTUPBOT_MOBILE_DESKTOP_HANDOFF=1` trên Worker tài khoản, gateway và ứng dụng desktop. Tắt cờ để dừng nhận yêu cầu mới; tác vụ dọn dẹp vẫn xóa các gói hết hạn.

Đặt biến Worker `STARTUPBOT_PILOT_ACCOUNT_ORIGIN` thành HTTPS origin của dịch vụ tài khoản do bạn quản lý. Nếu thiếu hoặc trỏ về dịch vụ upstream, Worker sẽ báo tài khoản chưa sẵn sàng. Với Worker pilot riêng, module `cloudflare-pilot-handoff.mjs` dùng lại các handler cấp danh tính máy, mã hóa và biên nhận của control-plane. Bind Durable Object `PilotHandoff` vào **một instance cố định**, D1 riêng vào `DB`, và mã SHA-256 của email được mời vào `INVITED_EMAIL_HASH`. Tạo migration D1 bằng `node --input-type=module -e 'import {pilotHandoffSchema} from "./apps/ai-pilot/cloudflare-handoff-schema.mjs"; process.stdout.write(pilotHandoffSchema())'`. Chỉ áp dụng migration này cho database pilot mới. Cho Worker và desktop dùng cùng broker. Worker gửi các request `/v1/mobile-drafts*` và danh sách máy tới instance đó, còn issuer và gateway AI của mobile tiếp tục dùng cấu hình tài khoản hiện hữu. Chỉ chuyển các route do `isHandoff` hỗ trợ và kiểm tra Origin cho request từ trình duyệt. Desktop đặt `OMB_CONTROL_PLANE_URL` bằng origin của Worker pilot. Broker kiểm tra OTP, owner và phiên nhận với issuer. Khóa bí mật ECDH ở lại máy nhận.

1. Trên máy tính, đăng nhập cùng tài khoản, mở ô soạn **trống** trong chat riêng của bot và bấm **Nhận việc từ điện thoại**. Giữ cửa sổ đó hoạt động.
2. Trên mobile, gửi yêu cầu như “Đối chiếu sổ sách trong MISA”, hoặc chọn **Làm việc trên máy tính**. Một máy đang nhận sẽ được chọn tự động. Khi nhiều máy cùng nhận, chọn tên và mã đang hiển thị trên máy mong muốn.
3. Khi đúng máy xác nhận mở bản nháp, điện thoại báo đã nhận và giữ bản gốc. Đọc lại rồi bấm **Gửi** ở desktop để sử dụng quyền, công cụ và quy trình duyệt sẵn có. Mất mạng hoặc chưa có máy nhận thì vẫn dùng được chat văn bản. Hệ thống không xếp lịch tự chạy khi máy bật lại.

Worker kiểm tra phiên email và chủ sở hữu installation. Mỗi ô soạn mở khóa nhận riêng. Nội dung đi qua broker dưới dạng bản mã AES-GCM, khóa được dẫn xuất bằng ECDH P-256 và giữ trong bộ nhớ desktop. Mã yêu cầu giữ nguyên khi thử lại. Biên nhận hết hạn sau một ngày; gói tin hết hạn không đọc được qua API và được dọn theo cron. Biên nhận xác nhận đã mở bản nháp; kết quả MISA/Excel do desktop trả về sau khi thực thi.

### Chat đồng bộ theo tài khoản

Ứng dụng gửi `X-StartupBot-Transfer-Source: 1` khi hỗ trợ hiển thị nguyên văn bản nháp ngay trong thẻ chọn máy. Gateway vẫn kiểm tra quyền của phiên và chủ sở hữu. Thiếu khả năng này thì gateway ẩn thẻ chuyển và từ chối câu trả lời cũ. `parentId` giữ thứ tự phân trang. `card.sourceMessageId` trỏ tới tin nguồn và `card.transferSource` chứa nội dung để đối chiếu riêng trong chat, ngoài tiêu đề và dòng xem trước.

Sau khi thẻ hết hạn, thử lại đúng `sendId`, luồng và nội dung qua API native để mở lại lựa chọn. Nếu gateway đã ghi lần chuyển đang chờ, chỉ phiên ban đầu được kiểm tra biên nhận. Không gửi lại bản nháp. Khi đã nhận, đọc biên nhận tại câu trả lời của tin nguồn. Chưa có nút riêng để mở lại từ lịch sử trên điện thoại. Bắt buộc dừng nhận yêu cầu, chờ xử lý hết và thay toàn bộ worker cũ trước khi bật chuyển. Ứng dụng mới vẫn có thể nhận thẻ cũ thiếu nguồn nếu gặp gateway cũ. Tải lại thẻ sau nâng cấp.

Khi `STARTUPBOT_ACCOUNT_CHAT_ORIGIN` trùng địa chỉ HTTPS của `OMB_CONTROL_PLANE_URL`, chọn **Tài khoản di động** trong menu StartupBot trên Mac hoặc menu Tệp trên Windows và Linux. Cửa sổ này chỉ mở khi chọn. Đổi tài khoản sẽ đóng cửa sổ cũ.

Bật `STARTUPBOT_MOBILE_ACCOUNT_CHAT=1` ở gateway để iPhone và máy tính đọc cùng hội thoại sau khi đăng nhập. Khi cửa sổ đang hiển thị, danh sách hội thoại và nội dung mới được cập nhật tự động. Yêu cầu cần ứng dụng trên máy tính hiện một thông báo trong hội thoại và có thể đọc lại khi máy lên mạng. Khi đồng thời bật chuyển bản nháp và kỹ năng desktop, người dùng web có thể chọn **Chuyển bản nháp đến máy tính** ngay bên dưới thông báo. Trong ứng dụng native, thẻ lựa chọn hiện khi phiên hiện tại đã cho phép chuyển bản nháp. Dù chỉ có một máy, người dùng vẫn chọn đúng tên và mã phiên. Gateway kiểm tra lại máy đang nhận trước khi gửi gói mã hóa. Sau khi mất xác nhận, thử lại cùng yêu cầu chỉ đọc trạng thái của lần gửi trước. Dòng xác nhận trên điện thoại ghi nhận bản nháp đã mở; việc thực thi vẫn cần một lần nhấn **Gửi** trên desktop. Trong pilot Electron, đặt `STARTUPBOT_ACCOUNT_CHAT_ORIGIN` bằng origin HTTPS đã cấu hình trong `OMB_CONTROL_PLANE_URL` để mở chat tài khoản bằng phiên đăng nhập desktop hiện tại.

### Mở lịch sử chat điện thoại trên máy tính bằng email

Bản desktop có thể mở **Tài khoản di động** và dùng cùng email với điện thoại.
Chỉ lịch sử lưu trên tài khoản được đồng bộ. Tệp, quyền điều khiển và tác vụ
trên máy riêng vẫn cần ghép đôi. Điện thoại dùng độc lập khi máy tính tắt.

Đặt biến đóng gói `STARTUPBOT_PACKAGE_MOBILE_ORIGIN` trong bản dựng desktop
hoặc biến kho cùng tên cho quy trình đóng gói. Chỉ dùng địa chỉ HTTPS đã
xác minh có cùng dịch vụ xác thực và dữ liệu với bản mobile. Địa chỉ đóng
gói được ưu tiên. Bản thử chưa gắn địa chỉ có thể đặt
`STARTUPBOT_ACCOUNT_CHAT_SIGN_IN=email` và `STARTUPBOT_ACCOUNT_CHAT_ORIGIN`.
Nếu không có địa chỉ, mục này ẩn. Chế độ đăng nhập bằng tài khoản desktop
cũ vẫn hoạt động riêng khi không chọn email và không gắn địa chỉ đóng gói.

Đăng nhập email dùng ứng dụng cục bộ, `/mobile/code`, `/mobile/login` với
`client=companion` và API native. Không mở trang web `/mobile`, không dùng
token desktop, không chuyển bản nháp sang máy tính. Kết nối lại chỉ tải dữ
liệu. Khi chưa rõ kết quả gửi, làm mới rồi thử lại cùng nội dung trong cùng
cửa sổ. Sau khi mở lại cửa sổ, kiểm tra lịch sử trước khi gửi lại.

Xem 50 tin gần nhất và chọn **Tin nhắn trước** để tải tiếp. Các thao tác đặc
biệt và gửi bằng khóa OpenAI trực tiếp cần thực hiện trên điện thoại.
Đóng cửa sổ xóa phiên và bản nháp khỏi bộ nhớ cục bộ. Phiên phía máy chủ
vẫn có thời hạn riêng. Các lịch đã được cấp quyền theo tài khoản tiếp tục
chạy sau khi đăng xuất thông thường trên dịch vụ hỗ trợ quyền này.
Trên dịch vụ cũ, đăng xuất có thể tạm dừng cả lịch trên thiết bị khác.
Hãy kiểm tra trên điện thoại những lịch cần duyệt lại.
Để tắt tính năng trên bản phát hành sau, bỏ biến đóng gói và dựng lại.

Chạy thử cục bộ với tài khoản, đường truyền và nhà cung cấp AI mô phỏng.
Cả hai lệnh dùng cửa sổ Electron và máy chủ StartupBot thật trong môi trường thử.

```sh
pnpm exec electron scripts/testing/mobile-account-window.smoke.mjs --email
pnpm exec electron scripts/testing/mobile-account-window.smoke.mjs
```

### Native personal OpenAI text pilot (disabled by default)

The independently reviewed model list is empty. Production refuses every
quote and admission, even with a policy file. The isolated tests replace the
list with a synthetic record. Leave `STARTUPBOT_MOBILE_OPENAI_POLICY_FILE` unset.
Adding a real record requires a separately reviewed code change with evidence
for the exact dated snapshot, project ID, tariff ID and pricing, tier, full context window,
output bound and validity interval. Use a new revision for changed terms.
Do not register models with variable charges outside the supported contract.
This backend slice has isolated HTTP coverage only. It adds no mobile UI,
managed billing, production credential, automatic settlement or deployment.
Never embed a service key in an app. A personal key passes through the trusted
gateway in memory on the confirmed HTTPS send. Disable body/header capture in the
proxy, tracing, crash reporting and client. Never paste a real key into a
ticket, shell command, repo, telemetry or chat.

The optional private JSON file contains `owner`, `project` (OpenAI project ID),
`keyHash` (lowercase SHA-256 of that owner's project-specific key),
`contextTokens` (verified full model context window), and `policy` below.
Verify ownership and project independently. Both contextTokens and maxInput
must equal the reviewed full context window. Prices must match exactly and
the requested output cap cannot exceed the reviewed bound. The gateway checks
these constraints when quoting, inside admission and immediately before HTTP.
The project and reviewed tariff (including validFrom and expiresAt in Unix
milliseconds) are bound to confirmation and recorded with the specification
digest. Show the tariff and expiry before consent. Clients must discard a quote
outside its validity interval on receipt and again before send, fetch a fresh
quote and obtain new consent. A quote checks exposure but
does not reserve capacity. Admission repeats that check atomically.
It reserves the full context at the uncached input rate plus the enforced
output cap at the output rate, rounding the sum up to whole micro-USD.
Unresolved rows from before independent bounds block new admissions until
reviewed. A matching specification cannot verify an invoice. The project header selects the project.
This single-owner pilot cannot share a founder key among other accounts.

Use native session authorization and obtain account, historyGeneration, threadId
and threadInstance from the authenticated messages scope. Start in an empty
thread. POST JSON to `/api/bots/{bot}/personal-quote` with those fields plus
`provider` (openai-direct), `payer` (personal), exact `model`, lowercase UUID
`id`, and `prompt` (up to 8192 UTF-8 bytes). Omit the key from quotes. Show the project,
terms, reservedMicros, provider, payer, single-prompt context and pending billing
to the user before consent. The gateway sends only this prompt to OpenAI Chat
Completions with store disabled. No tools, prior history or provider fallback.
After explicit consent POST the same fields plus transient `key` and the returned `confirmation`
to `/api/bots/{bot}/personal-messages`. Read the answer from thread history.
Use a compatible client that understands the provider pin. Legacy send is refused.
A pinned task reports its last admitted model, provider and personal payer.
Its model selection is read-only. Each message reports the model of its turn.
The bot default still applies to new ordinary tasks. UUID variants that differ
only in case conflict within the same owner, including pre-upgrade mixed-case
records. Preserve the original spelling for retries. Opaque IDs remain exact.
After a lost response refresh history and check the original ID. A duplicate
conflicts without dispatch. Never silently retry under a new ID.

The account/provider limit is ten admissions per minute and 250000 micro-USD
exposure including unresolved prior UTC days. This internal limit cannot cap
external project spending. A committed request that fails before the HTTP function is invoked can record
zero local cost with evidenceSource local-not-dispatched. The ID remains used.
This is a local non-dispatch receipt, never a provider invoice. A crash before
that receipt commits or any error after invoking HTTP leaves the hold unresolved.
Even completed streams leave cost unknown. Timeout,
stop, logout, erasure and HTTP errors do not prove absence of charges. Usage
counts are evidence only. A parsed usage frame is recorded before DONE. An
interruption before receipt can still leave no counts. Contradictory or
over-limit evidence blocks new direct admissions for that owner across restarts
and UTC boundaries. The original reserve can then understate exposure. Treat
the total as unknown, investigate the provider project and review all in-flight
work before resuming. Older lost observations cannot be reconstructed locally.
The OpenRouter reconciler cannot settle these rows.
Without approved independent reconciliation, holds can block future sends
indefinitely. Keep rollout blocked pending that process, retention review,
verified terms and project, client consent UI and an authorized real smoke.
Drain writers before upgrade or rollback, preserve ledger rows and disable new
admissions before restoring. Reconcile restored holds against external evidence.
Use one process for live stop and preview.

Supply a trusted, unambiguous operator record with explicit enablement,
revision, provider `openai-direct`, exact model, tier `default`, currency
`USD`, positive integer strings for maxInput and maxOutput, and usdPerMillion
decimal strings for input, cached input (`cached`) and output. Up to nine
fractional digits are supported. Cached input must be explicit, may be zero
and cannot exceed regular input. No other tier, surcharge or pricing band
is represented. Reject ambiguous source records before constructing objects.

The immutable snapshot binds the personal payer, owner, session proof, key
hash, thread and send ID to canonical terms. Keep the policy string private
in the existing usage row and bind its digest into the request fingerprint.
The ceiling assumes all input misses the cache and both token caps are
enforced. It is neither evidence of a charge nor a safe limit without a
verified bound on the entire encoded request including message overhead.

The read-only pin check compares the expected digest, current terms and
unsettled row inside the caller's transaction, including the separate session
proof column when present. Use the ledger's immediate write transaction for
admission. A match alone must never authorize dispatch or a retry. Keep uncertain charges pending until authoritative evidence is available.

#### Đọc mức sử dụng từ ứng dụng di động

`GET /api/account-usage` dùng phiên bearer của ứng dụng và trả `account` để đối chiếu trước khi hiển thị. Các số tiền tính theo micro-USD. `available` là số dư ví có thể dùng. Hai trường BYOK chỉ tính OpenRouter cá nhân trên toàn tài khoản, theo ngày UTC bắt đầu lượt. `byokTodayUTC` gồm phí đã ghi nhận và dự phòng còn chờ của hôm nay. `byokPendingBeforeTodayUTC` là tổng dự phòng còn chờ từ các ngày trước và vẫn tính vào hạn mức. Khi máy chủ cũ thiếu trường này, ứng dụng cần hiển thị trạng thái chưa có thông tin. Việc đọc số liệu không khởi chạy đối soát.

Với `X-StartupBot-Usage: quota-v1`, ứng dụng nhận hạn mức API cá nhân theo từng nhà cung cấp có phát sinh sử dụng hoặc giữ chỗ. Máy chủ xác minh tài khoản và đặt `private, no-store`. Trường `available` trong mỗi dòng là phần trần chi tiêu ngày UTC của StartupBot còn lại sau khi trừ chi phí đã quyết toán và mọi khoản giữ chỗ chưa giải quyết, kể cả từ ngày trước. Khi sang ngày mới, app phải đọc lại dữ liệu. Token đầu vào và đầu ra chỉ tính các lượt đã quyết toán trong ngày có số đo. Giá trị thiếu được giữ là `null`. Vòng này độc lập với ví, gói Cloud và số dư tại nhà cung cấp.

#### Trực vận hành khi còn dự phòng BYOK sau sự cố

Chỉ người vận hành được ủy quyền đọc bản sao nhất quán của đúng gateway. Dùng SQLite Backup API, bảo vệ bản sao như sổ gốc và giới hạn thời gian lưu. Từ thư mục này, chạy SQLite 3.42 trở lên trên snapshot đã nâng cấp schema.

```sh
sqlite3 -init /dev/null -readonly -bail "$SNAPSHOT" < byok-holds.sql
```

Mỗi khoản chưa rõ xuất hiện đúng một lần theo dấu hiệu đầu tiên. Tổng là dự phòng nội bộ tính bằng micro-USD. Báo cáo không xác minh chủ sở hữu hay phí. Kiểm tra đồng hồ và thời điểm snapshot trước khi đọc hạn. Nếu truy vấn lỗi hoặc có nhóm `clock_unavailable`, giữ nguyên dự phòng, kiểm tra phiên bản SQLite và đồng hồ rồi chạy lại. Trạng thái đang chạy được ưu tiên vì dấu stream có thể tạm thời. Kiểm tra lại trên snapshot mới khi lượt kết thúc. Không diễn giải lỗi thành số dư bằng không.

1. Với lượt đang chạy hoặc lease còn hạn, chờ gateway xử lý rồi lấy snapshot mới. Khi nghi tiến trình chết, xác minh trạng thái trên mọi gateway dùng chung sổ. Lease có hạn đã hết có thể trở lại luồng kiểm tra trong phiên gốc. Dấu kiểm tra không hạn có thể che một phản hồi bất lợi chưa kịp ghi. Giữ nguyên kể cả sau khi mọi tiến trình dừng.
2. Với `check_original_session`, hướng dẫn chủ tài khoản đã xác thực kiểm tra trong trang chi phí của chính phiên gốc. Chỉ dùng nút đối soát nếu gateway còn cho phép. Báo cáo không kiểm tra khóa, issuer hoặc metadata. Đăng nhập lại cùng email không thay thế bằng chứng phiên. Sau thành công đọc lại biên nhận và hạn mức, đối chiếu snapshot mới.
3. Với dấu stream, cờ upstream, trùng generation ở bất kỳ sổ nào, mất nguồn gốc, nhà cung cấp khác, phiên không còn hiệu lực hoặc xác minh thất bại, giữ nguyên dự phòng và chuyển người phụ trách đối soát. Không sửa SQL, xóa marker, mượn khóa, gửi lại prompt hoặc dùng lệnh ví managed. Tuổi khoản giữ, lỗi mạng, ảnh Activity và việc thiếu dòng hóa đơn đều không chứng minh chưa phát sinh phí.
4. Ghi hồ sơ hạn chế truy cập gồm mã vụ việc, thời điểm UTC, phạm vi gateway, nhóm dấu hiệu, dự phòng và kết quả kiểm tra. Không đưa snapshot, khóa, cookie, nội dung chat hoặc định danh giao dịch vào log hay ticket chung. Khi cần ngoại lệ, phải đối chiếu trong môi trường được phép chủ tài khoản, nguồn thanh toán, khóa và phiên cấp lượt, generation duy nhất, model, kết thúc, phí chính xác và mọi hóa đơn upstream với bằng chứng độc lập từ nhà cung cấp. Chưa có đường ghi ngoại lệ được duyệt. Giữ khoản chờ đến khi có quy trình xác minh, ghi nguyên tử một lần và kiểm toán riêng. Nếu hạn mức bị chặn, thông báo rõ cho chủ tài khoản và tạm ngừng mở rộng nhóm bị ảnh hưởng.

### Phạm vi bản nháp riêng trên thiết bị

Gateway thử nghiệm trả `account`, `historyGeneration` và `threadInstance` cùng trang tin nhắn đã xác thực ở `GET /api/threads/:id/messages`. Có thể dùng `?limit=1` để kiểm tra lại. Mã phiên bản hội thoại được cấp khi đọc lần đầu, lưu cùng cơ sở dữ liệu và bị xóa khi xóa hội thoại. Tạo lại cùng ID công khai sẽ nhận mã khác. Mã này không thay thế xác thực.

Ứng dụng phải gắn bản nháp với kết nối, tài khoản, ID hội thoại và phạm vi gốc. Chỉ hiện lại sau khi xác nhận đủ các trường và đúng phiên đang dùng. Khi gửi bản nháp, gọi `POST /api/bots/:id/scoped-messages` với ba trường gốc bên cạnh `threadId`, `sendId`, `text` và tùy chọn model. Không gắn phạm vi mới cho nội dung cũ. Khi thiếu thông tin, mất kết nối, đổi phiên hoặc gateway từ chối, không tự chuyển sang tuyến gửi cũ. Tuyến cũ vẫn dùng được cho ứng dụng cũ và không bảo vệ bản nháp đã lưu. Tuyến mới từ chối chuyển tự động sang desktop kiểu cũ.

Trước phát hành cần kiểm lại phạm vi bản nháp cùng xóa lịch sử, chọn model và đối soát trên đúng bản triển khai. Dừng nhận lượt, chờ xử lý xong và thay toàn bộ worker trước khi bật phía ứng dụng. Không dùng lẫn phiên bản. Khi quay lui hoặc khôi phục bản sao lưu, vô hiệu hóa bản nháp đã lưu trước khi cho phép khôi phục nội dung. Bản sao SQLite có thể chứa định danh cũ.

### Lời nhắc hằng ngày và trang Hôm nay

Trong phần lịch sử của web `/mobile`, người dùng đã đăng nhập có thể đặt tối đa 24 lời nhắc hằng ngày. Gateway lưu giờ địa phương cùng múi giờ IANA của trình duyệt. Bộ tính lịch Croner của dự án xử lý cả ngày chuyển giờ mùa hè. Cài dependency của workspace bằng `pnpm install --frozen-lockfile` khi triển khai tính năng này.

Mỗi 15 giây, gateway kiểm tra lịch đến hạn và ghi một biên nhận SQLite cho từng lời nhắc, kể cả khi điện thoại ngoại tuyến. Khi gateway hoạt động trở lại sau nhiều ngày, nó ghi một biên nhận cho mốc đến hạn đầu tiên bị bỏ lỡ rồi chuyển đến lần kế tiếp trong tương lai. Mỗi lời nhắc giữ tối đa 32 biên nhận. Xóa lời nhắc cũng xóa các biên nhận của nó. Việc xóa lịch sử chat có phạm vi riêng.

Web tải biên nhận và các phản hồi AI đã hoàn tất khi mở mục **Hôm nay và lời nhắc**, sau đó cập nhật mỗi 15 giây khi mục này đang hiển thị. Ngày được xác định theo lúc phản hồi hoàn tất. Các lượt cũ thiếu thời điểm hoàn tất và biên nhận bàn giao cho máy tính không xuất hiện trong danh sách hoàn tất. API native `GET /api/today?since=<epoch_ms>` dùng cấu trúc TodayReport hiện có và bổ sung mảng `reminders`; số routine đã chạy và ước lượng thời gian tiết kiệm chỉ tính khi có bằng chứng. Lời nhắc không khởi chạy Routine AI, không sử dụng ví và không gửi push khi ứng dụng đóng.

Trên iOS và Android standalone, mở **Cài đặt → Hôm nay và lời nhắc** để xem phản hồi đã hoàn tất trong ngày địa phương, các lời nhắc đã ghi nhận và lần hẹn tiếp theo. Ứng dụng đọc lại mỗi 15 giây khi màn hình đang mở. Khi tạo hoặc xóa, ứng dụng gửi tài khoản và phiên bản danh sách vừa xem qua `POST /api/reminders/create` hoặc `POST /api/reminders/remove`. Khi chọn xóa, ứng dụng chờ 10 giây để người dùng hoàn tác trước khi gửi yêu cầu. Rời màn hình hoặc đưa ứng dụng xuống nền trong khoảng chờ sẽ hủy thao tác. Sau khi gửi, không thể dùng Hoàn tác để thu hồi yêu cầu. Xóa thành công cũng xóa các lần ghi nhận của lời nhắc. Nếu kết quả chưa rõ hoặc có xung đột, hãy kiểm tra danh sách mới trước khi thử lại.

Reminder editing is disabled until all gateway writers understand updated schedules and retained receipt titles. Enable it only after a coordinated upgrade; do not roll back to an incompatible writer after editing. Push notifications require separate delivery qualification.

Scheduled AI grants are limited by the issuer session's expiry, which is shown before approval. The control plane must expose the schedule proof endpoints before the gateway upgrade; an unavailable issuer or a grant without a proof fails closed. Pause and drain all old gateways before upgrading or rolling back: the SQLite dispatch fence blocks an old scheduler after migration, but cannot fence an old process before migration or a restored database that lacks the fence. The proof only checks session liveness; it cannot sign in or change the account. Revocation can race an already-authorized provider dispatch, whose cost may need reconciliation. Backup restoration still requires the independent restore authority and worker exclusion described in the restore qualification; this proof does not implement them.

### Account deletion review (isolated pilot only)

No production operator or external deletion worker is configured. The server CLI
does not enable submission. Only an embedding with an assigned private reviewer
may explicitly set `settings.accountDeletionReview=true`. The web account tools
then show the scope, a warning to export and resolve credit first, and a separate
confirmation. Do not enable this for customers until there is a staffed process,
purpose-specific verification mail, a retention decision, a way to record external
outcomes and a tested restore procedure that reapplies revocations.

Native clients can check availability without sending mail by posting only
`{"account":"<current account id>"}` to `/api/account-deletion/preflight` with
their current gateway session. Show the option only on HTTP 200 with version
`1`, acceptanceState `external_review_required`, and a valid maskedEmail hint
(e.g. `a***@e***`). Hide it on any other result, including unsupported email
formats. Discard stale responses after a session change. Never cache or log
the hint. It may collide or change and is only for display. Bind requests to
the same account and session. Preflight creates no challenge or receipt and
does not guarantee eligibility. Start and confirm still enforce their own
checks. Only an accepted confirmation establishes a pending review.

This review depends on the integrated reminder, model and AI schedule
tables. Do not apply it to a history-only gateway. Before any rollout, integrate
and retest current session, payer and provider-ledger changes together. Drain
old gateway writers before migration. Closing a session removes its personal
provider key. A later reconciliation that requires the original session and key
cannot run after closure. Any personal usage row for the owner with unknown
cost blocks both start and confirmation (409, deletion_usage_pending), across
all dates and providers. The block does not settle or release anything. A
confirmed zero is distinct from an unknown cost. Start a new request after
review. Before rollout, provide a private operator path for unresolved cases,
including users who have already lost the original session. Do not infer a
charge or release from missing credentials.

Both `/mobile/account-deletion/` and `/api/account-deletion/` accept POST.
`start` uses the verified session address and the existing issuer sign-in OTP.
Save the private receipt key separately and re-enter it after hiding the original. Lost keys cannot be reissued. `confirm` checks the explicit
action, fresh issuer identity and original identity. Under the SQLite write lock
it checks the session again, the five-minute challenge, owner, address digest,
receipt digest and outstanding billing. Pending orders and live subscriptions
block closure. A committed request returns 202. After a lost response, submit
the key in the body to `receipt`, including after logout. This status capability
cannot authorize deletion. A missing receipt does not prove an in-flight
confirmation failed. Never log the key.

The receipt field `gateway=access_revoked_active_chat_removed` describes the
local access and active chat changes only. Accounting and the issuer subject
can remain. Neither this field nor HTTP 202 confirms account-wide erasure.

The transaction fences gateway login and managed dispatch, removes active
private chat, reminders, schedules and gateway sessions, and preserves
accounting. Already admitted inference can still settle. A managed secret may
remain while requests need reconciliation. The deletion marker prevents reuse
of the same issuer subject at this gateway. Logical deletion does not scrub
SQLite pages, WAL, copies, devices or backups.

Run `node apps/ai-pilot/server.mjs account-deletion-queue` against the intended
pilot database in a private operator environment. Protect the output containing
issuer subjects. Track the reference in a restricted case record. Each receipt
stays `external_review_required`. No automatic notification or completion is
implemented. Verify each identity binding separately before any external action.

* Inventory installations and provider grants before revoking the credentials
  required for cleanup. The existing Composio broker erase operation needs
  installation authority. Retry its 202 response and honor shared-user retention.
* Revoke issuer sessions and installation access and verify endpoint, tunnel
  and DNS cleanup independently. Review devices, local transcripts and caches.
* The `web-pins-and-notes` review covers the account workspace in the web
  service. Verify the issuer subject, revoke its sessions and reconcile the
  account's `workspace-review/v1` record with the external reviewer. Confirm
  removal and check that stale writes cannot restore it. A mobile receipt
  alone does not verify that removal. Never infer ownership from an email or
  erase a paired desktop's personal files.
* Inbox has separate identity and storage. Never join by email or cascade a room
  owner deletion through other members' posts. Review memberships, saved copies,
  files and continuing shared rights.
* Resolve holds, credit, subscriptions, refunds and disputes. Review retained
  accounting fields for minimization and revoke remote keys when safe. No store
  cancellation or retention deadline is implied. Review providers and backups.

[OpenMausBot's published guidance](https://github.com/milind-soni/OpenMausBot/blob/f146eefbcc51e51c776625180c288b33c8b84a3f/docs/ios-privacy.md#L93-L113)
separates privately verified hosted requests from local computer data. Its
support channel does not operate this fork.

### OPC · thử nghiệm nội bộ

Chỉ dùng máy chủ thử và dữ liệu giả. Mặc định không có quyền tạo công ty. Để thử phần mềm độc lập
với số dư AI, đặt `STARTUPBOT_OPC_PILOT_OWNERS` thành danh sách ID tài khoản bất biến phân cách bởi
dấu phẩy. Đây là quyền cấp riêng, vẫn có hiệu lực khi gói thử hết hạn. Không dùng email. Để kiểm tra
quyền theo thanh toán, bỏ tài khoản khỏi danh sách và đặt `STARTUPBOT_OPC_SANDBOX_CATALOG_VERSION`
trùng chính xác phiên bản danh mục thử. Cấu hình này áp dụng cho cả gói tháng và năm thuộc phiên bản đó.
Không đổi giá trong cùng phiên bản. Không cấu hình trên hệ thống thật.

Mở /mobile trên origin thử, đăng nhập và chọn Công ty của tôi. Xem lại mẫu và nguồn trước khi lưu.
Mục Hôm nay hiển thị ưu tiên, vướng mắc, hạn theo ngày trên thiết bị khi mở công ty và lịch kiểm tra.
Mở bản nháp từ mục này để tới đúng nội dung. Thao tác mở không duyệt, gửi hoặc đăng nội dung.
Nếu nguồn đã cũ, kiểm tra lại trước khi duyệt. Việc xác nhận lại nguồn sẽ xóa kế hoạch chưa hoàn tất,
cần chọn lại các bản còn thiếu. Các số đo phí chỉ áp dụng cho bản nháp hiện có và không bao gồm máy chủ.
Mỗi công ty giữ hồ sơ hiện tại và tối đa bốn bản cũ trong SQLite. Sửa hồ sơ thay thế kết quả hiện tại
sau bước xem lại và giữ thống kê duyệt, thời gian và phí theo công việc, không giữ nội dung bản nháp cũ.
Lịch mặc định và lịch trên máy tính chỉ kiểm tra khi mở công ty. Trên gateway thử nghiệm, chủ tài khoản
có thể bật riêng lịch máy chủ hằng ngày hoặc hằng tuần. Cần máy chủ hoạt động và phiên được đơn vị
cấp tài khoản xác nhận. Khi bị gián đoạn chỉ kiểm tra bù một lần. Hệ thống bỏ qua nguồn quá 24 giờ
và nguồn chưa đổi, giữ 32 lần kiểm tra gần nhất. Không phát thông báo, không gọi AI. Đăng xuất hủy
lịch máy chủ. Khi hạ phiên bản, hủy lịch máy chủ trước khi quay về bản chỉ hỗ trợ lịch khi mở app.
Tạm dừng để chặn việc mới. Hủy lịch để chấm dứt các lần kiểm tra. Thu hồi để xóa dữ liệu nguồn,
lịch và kết quả trong cơ sở dữ liệu hoạt động. Bản xuất và bản sao lưu cần xóa riêng.
Duyệt bản nháp chỉ ghi nhận đánh giá nội bộ. Không có lệnh gửi, đăng, gọi AI hoặc chi tiền.

Trên iPhone, dùng tài khoản di động có quyền thử và mở **Cài đặt → Hôm nay và lời nhắc → Công ty của tôi**.
Chọn **Tạo**, điền hồ sơ, kiểm tra lại rồi lưu. Hồ sơ mới chưa cấp quyền dùng dữ liệu khách hàng.
Dùng web để bổ sung nguồn, xác nhận lại dữ liệu quá 24 giờ, xuất hoặc xóa hồ sơ và quản lý lịch.
Mở công ty trên điện thoại cũng có thể chạy lịch đến hạn. Tạm dừng hủy phần kế hoạch còn lại.
Nếu mất kết nối khi lưu, tải lại danh sách rồi kiểm tra công ty trước khi thử lại.
Khi hết quyền, mục công ty trên iPhone sẽ ẩn. Các thao tác quản lý dữ liệu vẫn có trên web.

Khi hết kỳ, hủy gói, hoàn tiền dù chỉ một phần, có tranh chấp chưa giải quyết hoặc sai phiên bản,
quyền theo gói bị dừng. Người dùng vẫn có thể đọc, xuất, dừng, thu hồi và xóa. Không yêu cầu khách mua lại.
Đơn cũ có thể chặn mua cho tới hết kỳ. Đối chiếu kỳ, đơn và trạng thái hoàn tiền trên môi trường thử.
Nếu cần tiếp tục thử sau khi đã xác nhận, cấp quyền thử riêng có thời hạn theo dõi thủ công, ghi lý do
và gỡ ID khi kết thúc. Không sửa sổ ví. Khi tắt thử nghiệm, bỏ cả hai cấu hình và khởi động lại.
Giữ phiên bản có chức năng xuất và xóa cho đến khi xử lý xong mọi dữ liệu thử.

Hai API ví thử POST /wallet/opc/code và /wallet/opc/attribute dùng phiên ví, ID tài khoản và phiên bản
danh mục đang mở. Gán mã cần code và confirm=true trước đơn đầu tiên. Không có giao diện chi trả.
Hàm đối soát nội bộ opcReferrals.estimate cần bằng chứng số thuế còn lại theo từng khoản thu và số
đã hoàn lũy kế. Thiếu dữ liệu thì kết quả chưa xác định. Chính sách v1 tính 10% số đủ điều kiện,
làm tròn xuống theo đơn vị nhỏ nhất của tiền tệ, loại trừ nạp thêm. Đây là dự tính chờ duyệt.
Chưa có phê duyệt chi, xử lý gian lận đầy đủ hoặc trả tiền. Không dùng làm cam kết với đối tác.

### OPC draft batches

Open a reviewed company and choose **Prepare several drafts**. Check the selected tasks and source before starting.
Sales requires consent, a question and a customer. Cash requires a balanced statement and separate reference.
The gateway accepts only the predefined draft kinds with a zero paid-call limit. Individual decisions remain separate.

Closing the panel stops new requests. Requests already sent can finish. After a disconnect, reopen the company and
check saved drafts. Continue only the remaining work, or cancel it. A pause invalidates the plan. Resuming requires a
new selection. Canceling or pausing keeps completed drafts. Editing, revoking or deleting the source can remove them.
A scheduled or manual draft that satisfies a pending step is identified by its origin. Only one plan can be pending
per company, and a new selection replaces the completed plan metadata. Export before changing records.

The browser overlaps independent HTTP requests, with lower concurrency on constrained devices. The gateway bounds
concurrent issuer checks for these requests per owner and process. It rechecks the current session, grant, source
age and plan before a serialized SQLite mutation. No background worker, paid retry or provider route is enabled.
A busy response stops further launches. Reload before continuing. The controls do not limit other pilot features.
Do not use this as a general scheduler for paid tools or external actions.

Run `node scripts/testing/opc-work-benchmark.mjs` for 12 paired single-company trials per issuer condition on
synthetic data. The delayed condition adds 15 ms inside the test issuer. The timing covers the five step requests,
excluding setup and human review. Peak RSS includes the fixture. These numbers do not measure human acceptance.

### Dùng thử công ty trên máy tính

Trong ứng dụng, chọn **Công ty của tôi trên máy này** từ menu StartupBot trên macOS hoặc Tệp trên Windows và Linux.
Bản thử dùng dữ liệu mẫu và lưu riêng trong `company-preview/companies.sqlite` thuộc thư mục dữ liệu Electron.
Mọi không gian và tài khoản StartupBot cùng dùng hồ sơ hệ điều hành này đều có thể mở dữ liệu đó.
Dữ liệu không được mã hóa riêng, không tải lên gateway và không đồng bộ với iPhone.
Không nhập thông tin khách hàng thật. Dùng chức năng xóa công ty để gỡ dữ liệu thử, xóa riêng các tệp đã xuất.
Cửa sổ chỉ mở khi người dùng chọn. Tạo bản nháp dùng mẫu trên máy. Lịch chạy khi mở công ty.
Muốn dùng cùng dữ liệu gateway với điện thoại, mở **Tài khoản di động** khi có cấu hình pilot và quyền truy cập.

### Private account chat trial

The optional server-side `personalOpenAI` binding is for one owner's existing empty chat on a trusted deployment. It is separate from the transient-key interface above. Normal builds have no approved project digest and cannot authorize this tariff. An operator must verify the provider project and bind its SHA-256 digest in a separately reviewed build. Keep the credential, project, key digest, owner digest and thread together in a secret binding outside the repository. Never use a platform key or configure the same binding for multiple owners. The binding has no client-facing enrollment API.

The native client sends `storedKey: true` instead of a key. The server checks the session owner, thread and generation. The quote commits to the current prompt and up to four previous complete exchanges from this personal chat, with a total text budget of 16 KiB. The iOS and desktop pilot clients require confirmation for each send. An old client cannot submit a managed turn to the bound thread. Other threads keep their existing provider.

Stored-key sends additionally require a signature from a separately provisioned device. Configure `personalApprovalKeys` as at most eight operator-verified base64 uncompressed P-256 public points for this one binding. The server accepts no enrollment via mobile login. Missing pins leave history readable and block paid sends. Obtain public points in person from the enrolled QA installations. Never copy private material between clients or reuse a device list for another account. Removing a point revokes that installation for subsequent sends. Disable the binding if the account or device is compromised.

The pilot iOS app signs inside the Secure Enclave. Its debug-only provisioning helper returns the public point. On macOS provision a P-256 signing key in the isolated Electron profile, storing only the safeStorage-encrypted PKCS#8 PEM in `personal-approval-v1.bin`. The main process signs after the local dialog. The renderer never receives the proof. Neither client sends the OpenAI credential. This assumes trusted native processes on unlocked devices. It does not attest to a human gesture on a compromised OS.

The signature binds the exact quote to the issuing session, turn ID, conversation, prompt, recent context and price. The server checks the signature and time window (90 seconds old, up to 10 seconds ahead) before releasing the provider key to dispatch. Transactional admission consumes the turn ID before provider I/O. A lost response requires checking delivery, never silently signing another turn.

The [GPT-4o mini snapshot](https://developers.openai.com/api/docs/models/gpt-4o-mini) uses standard USD rates per million tokens of 0.15 input, 0.075 cached input and 0.60 output. Reserve at most 128,000 input and 1,536 output tokens, or 20,122 micro-USD. The private tariff expires at 00:00 UTC on January 12, 2027, ahead of [model retirement](https://developers.openai.com/api/docs/deprecations/). Unsettled reservations count towards the existing exposure limit. This trial has no automatic reconciliation, Android sender or general availability. If delivery is uncertain, check the transcript and provider usage before retrying.

To roll back, disable personal sends first. Restore only a version that enforces approval or has no private binding. Revoke the provider key if needed. Preserve thread pins, usage and pending reservations. Verify history remains readable and managed sends to a pinned personal thread still fail.
