# Ví AI nội bộ của StartupBot

Pilot dùng Stripe **test mode** cho gói tháng, năm và credit mua một lần. Mã nguồn không có đường checkout live. Gateway dùng OpenRouter theo từng tài khoản. OpenRouter tính chi phí thật khi quản trị viên tự cấp khóa quản trị và chạy inference. Bộ test dùng nhà cung cấp giả lập, không cần khóa hoặc thẻ.

## Chạy trên máy thử

Dùng Node 24.2 trở lên và một thư mục dữ liệu riêng, bên ngoài repo. Dịch vụ chỉ lắng nghe trên 127.0.0.1. Để thử nhiều máy, chuyển tiếp cổng riêng đến cùng dịch vụ pilot và cùng cơ sở dữ liệu. Chỉ quản trị viên dịch vụ giữ database, các secret và quyền chạy CLI.

```sh
export STARTUPBOT_PILOT_DB=/path/to/private-pilot/wallet.sqlite
export STARTUPBOT_PILOT_CATALOG=/path/to/private-pilot/pricing.json
cp apps/ai-pilot/catalog.example.json "$STARTUPBOT_PILOT_CATALOG"
node apps/ai-pilot/server.mjs issue-token IMMUTABLE_STARTUPBOT_ACCOUNT_ID
node apps/ai-pilot/server.mjs serve
```

Để khách vào ví bằng tài khoản StartupBot, đặt `STARTUPBOT_PILOT_ACCOUNT_ORIGIN` thành origin control plane đã chọn và chạy `node apps/ai-pilot/server.mjs invite ACCOUNT_ID EMAIL`. Khách nhập email trong ví và xác nhận OTP. Gateway kiểm ID bất biến bằng phiên đã ký qua `/v1/me` trước khi tạo phiên ví 8 giờ. Các thiết bị dùng chung số dư của cùng ID. `revoke-token ACCOUNT_ID` thu hồi lời mời, phiên ví và mã engine.

Với fixture ngoại tuyến, cấp token bằng ID tài khoản đã xác minh từ control plane. Cấp lại với cùng ID thay mã cũ, giữ sổ cái và thu hồi mã engine. Gửi mã riêng cho đúng người thử. Ví mở ở `http://127.0.0.1:8537`. Bản build nội bộ có thể đặt `VITE_STARTUPBOT_AI_PILOT=sandbox` để hiện đường vào ví trong Cài đặt → Tài khoản. Bản mặc định ẩn đường này.

Trong ví, khách xem riêng phần còn trong gói, credit mua thêm, ngày hết kỳ, đơn chờ và lịch sử dùng. Để nối vào bot, cấp mã engine từ ví rồi thêm endpoint tương thích OpenAI `http://127.0.0.1:8537/v1` trong **máy chủ StartupBot cá nhân**. Chat, tác vụ và helper dùng endpoint đó tính cho chủ mã. Mã engine chỉ gọi inference và đọc catalog. Trên Team Cloud, engine từ chối lưu mã pilot cá nhân. Người thử dùng giao diện ví theo đăng nhập khi dùng chung máy.

## Đổi giá

Chỉnh bản sao của `catalog.example.json` rồi thay tệp nguyên tử. Dịch vụ đọc lại catalog trên mỗi request. Tăng `version` khi thay báo giá. Mỗi dòng có `amountMinor` là đơn vị tiền nhỏ nhất của Stripe và `creditMicros` là phần triệu USD chi phí inference. Với USD, `900` là 9 USD. Ví dụ năm cấp toàn bộ allowance một lần cho năm đã thanh toán. Credit mua thêm giữ sang kỳ sau. Đổi giá chỉ ảnh hưởng checkout mới. Giá, tiền tệ và quyền sử dụng cho đơn đang chờ và các kỳ gia hạn của thuê bao cũ theo snapshot của đơn ban đầu. Khách có thể tắt gia hạn trong ví.

## Đối soát sandbox

Cấu hình `STRIPE_TEST_KEY` (test secret hoặc restricted test key có quyền tương ứng), `STRIPE_TEST_WEBHOOK_SECRET`, `OPENROUTER_PILOT_MANAGEMENT_KEY` của workspace pilot riêng, `STARTUPBOT_PILOT_ENCRYPTION_KEY` (32 byte ngẫu nhiên mã hóa base64). Giữ nguyên khóa mã hóa giữa các lần khởi động và sao lưu riêng. Chuyển webhook sandbox đến `/stripe/webhook` bằng Stripe CLI `listen --forward-to http://127.0.0.1:8537/stripe/webhook`. Các sự kiện gồm checkout hoàn tất/hết hạn, invoice đã trả, charge hoàn tiền và mở/đóng tranh chấp, và cập nhật/xóa thuê bao (`customer.subscription.updated`, `customer.subscription.deleted`). Redirect chỉ mở lại ví. Sổ cái đọc lại đối tượng sandbox, đối chiếu đơn và tiền rồi mới cấp quyền. Gia hạn thất bại không mở thêm kỳ. Hết kỳ sẽ tự hết allowance. Khi Stripe đang thu lại một kỳ gia hạn thất bại, khách vẫn có thể tắt gia hạn và chỉ mua được thuê bao thay thế sau khi Stripe xác nhận thuê bao cũ đã chấm dứt và phần trong gói đã hết kỳ. Khoản hoàn từng phần dựa trên số hoàn tích lũy. Tranh chấp giữ lại phần credit tương ứng số tiền bị tranh chấp. Khi thắng tranh chấp, phần này được trả lại và phần đã hoàn tiền vẫn được trừ.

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

Chuyển tiếp thêm `GET /api/mobile-providers` cho app native và `GET /mobile/providers` cho web. Cả hai yêu cầu phiên hiện tại đã xác minh với issuer. Phản hồi có `version: 1`, `account` và `engines`. Khi đổi tài khoản hoặc phiên, bỏ kết quả cũ. Nếu gateway cũ trả 404, tiếp tục luồng hiện có qua `/api/instances` hoặc `/mobile/threads`.

Mỗi engine có `instanceId`, `driverKind`, nơi chạy `execution`, danh sách `capabilities`, `defaultModel`, `models` và `routes`. Hiện chỉ có `startupbot-text` chạy chat văn bản tại gateway qua OpenRouter. Tên model như `openai/gpt-4.1-mini` không chứng minh có kết nối trực tiếp tới OpenAI. Mỗi model công bố số token đầu ra tối đa và trần giá đầu vào, đầu ra tính bằng USD trên một triệu token. Không suy ra hỗ trợ công cụ, tệp, lịch tự động hay engine trên máy tính từ quyền chat văn bản.

Trên iOS, mở **Cài đặt → AI cho cuộc trò chuyện mới** trong phiên độc lập để xem cấu hình ví, cổng xử lý, nhà cung cấp và trần giá của từng model. Màn hình chỉ đọc này xác minh tài khoản theo mã kết nối của phiên đăng nhập. Khi gateway cũ hoặc danh mục không tương thích, ứng dụng báo không xem được cấu hình. Việc ghép máy tính và chọn model hiện có vẫn giữ nguyên. Danh mục chưa cho biết nguồn trả phí của từng hội thoại.

Mỗi route giữ giá trị `provider` của giao thức gửi hiện tại. `payer` cho biết nguồn chi phí và `credentialScope` cho biết phạm vi kết nối.

- `managed` dùng ví tài khoản. Trạng thái `paused` khi thiếu hoặc tắt ngân sách chung, `unconfigured` khi thiếu cấu hình khóa, `configured` khi có cấu hình cục bộ.
- `openrouter` dùng kết nối cá nhân của phiên web, chỉ xuất hiện khi bật OAuth. Trạng thái là `connectionRequired` hoặc `connected`. Đăng nhập cùng email trên điện thoại không chuyển kết nối từ trình duyệt.

Danh mục chỉ mô tả cấu hình cho chat mới. Việc đọc danh mục không cấp credit, tạo khóa, đổi bên trả phí hay gọi model. Mỗi lần gửi vẫn kiểm tra ràng buộc hội thoại, quyền, ngân sách và hạn mức. Trạng thái cấu hình không xác nhận số dư hay kết nối thực tế. Giữ nguyên lựa chọn khi gặp engine hoặc route chưa hỗ trợ và yêu cầu người dùng quyết định trước khi đổi bên trả phí.

## OpenRouter của người dùng

Ứng dụng đọc `GET /api/account-usage` và đối chiếu `account` với tài khoản đang mở. Web và ứng dụng nhận số tiền theo micro-USD. Với OpenRouter cá nhân, `byokTodayUTC` tính các lượt bắt đầu hôm nay theo UTC. `byokPendingBeforeTodayUTC` cộng dự phòng chưa đối soát của các ngày trước. Nếu máy chủ cũ thiếu trường này, hiển thị chưa có số liệu. Báo cáo có thể đọc sổ cũ chỉ có OpenRouter hoặc lọc theo nhà cung cấp khi cột này tồn tại. Nếu nguồn thanh toán không xác định, báo cáo từ chối trả số tiền.

Trước khi nhận lượt OpenRouter cá nhân, gateway cộng phí của các lượt bắt đầu hôm nay theo UTC, mọi khoản còn chờ từ tất cả các ngày và dự phòng của lượt mới trong cùng giao dịch ghi. Mức này dựa trên số liệu trong sổ. Giữ OAuth tắt cho đến khi kiểm chứng đối soát bằng chứng phí, bảo vệ ID giữa các nguồn thanh toán và dừng toàn bộ worker cũ trước khi di chuyển dữ liệu. Gateway thử nghiệm từ chối cấp dự phòng cá nhân mới khi phát hiện cột nhà cung cấp trên sổ đã nâng cấp. Không dùng bản này để ghi vào sổ đó.

Đặt `STARTUPBOT_MOBILE_OPENROUTER_OAUTH=1` trong môi trường thử để hiện mục Nhà cung cấp AI. Mỗi phiên cần người dùng tự chọn kết nối. Gateway dùng callback cố định `/mobile/callback`, state một lần, S256, xác minh phiên và kiểm tra hạn mức còn dương qua API thông tin khóa. Cấu hình reverse proxy phải bỏ toàn bộ query string khỏi access log của callback. Trang callback bỏ mã khỏi URL trước khi xử lý. Không bật trên origin chứa script hoặc analytics bên thứ ba.

Khóa được mã hóa riêng cho phiên và bị xóa khỏi gateway khi ngắt kết nối hoặc dọn phiên hết hạn. Người dùng có thể thu hồi khóa tại OpenRouter theo đường dẫn trong UI, kể cả khi exchange hỏng sau khi nhà cung cấp đã cấp khóa. Hội thoại dùng BYOK được gắn với hash của khóa đã chọn. Đổi payer hoặc dùng khóa khác trên một thiết bị khác cần hội thoại mới. Không chuyển hội thoại dùng khóa cá nhân sang ví StartupBot khi thiếu key hoặc hết credit. Chi phí BYOK được ghi vào bảng riêng; một account được giữ trước tối đa $0,25/ngày và 10 lượt/phút trên đường này. Khoản có chi phí chưa xác định tiếp tục chiếm hạn mức qua nửa đêm và có thể chặn lượt mới vô thời hạn. Cần đối chiếu generation với Activity của đúng khóa. Giảm thiểu khiếu nại bằng cách thử một kết nối thực có hạn mức, đối chiếu Activity rồi thu hồi key trước beta. Xem [hướng dẫn PKCE chính thức](https://openrouter.ai/docs/guides/overview/auth/oauth) và [điều khoản dịch vụ](https://openrouter.ai/terms).

## Theo dõi ngân sách

`node apps/ai-pilot/server.mjs budget-status` đọc cùng DB và catalog, in tổng exposure theo ngày/tháng UTC, số lượt chưa đối soát, thời điểm hold cũ nhất và mức cảnh báo. Tất cả số tiền là micro-USD. Trên 80% nên kiểm tra ledger và hạn mức workspace; từ 95% nên tạm dừng nhận lượt mới nếu chưa phê duyệt thêm ngân sách. Chỉ sửa credit sau khi xác minh hóa đơn/generation. Không đưa transcript, email hoặc khóa vào metric.

Khi nâng cấp ledger lớn, lần mở đầu tiên dựng tổng quyết toán theo ngày trong một transaction. Dự trù cửa sổ bảo trì cho bước backfill theo kích thước DB. Trigger SQLite cập nhật cả khi công cụ cũ quyết toán một hold. Dự phòng chưa rõ chi phí tiếp tục tính vào cả hai trần. Dùng `node scripts/testing/mobile-cost-simulation.mjs` để tái tính các giả định kinh doanh trong báo cáo founder.

## Kiểm soát phiên và hạn mức Mobile

Catalog cũ tiếp tục dùng `model`, `maxOutput`, `maxPromptUsdPerMillion` và `maxOutputUsdPerMillion` ở cấp gốc. Để người dùng chọn thêm mô hình, khai báo `mobileModels` là mảng có tối đa 31 mục. Mỗi mục cần cả bốn trường trên. Ví dụ cấu trúc: `{"model":"vendor/model-id","maxOutput":512,"maxPromptUsdPerMillion":0.5,"maxOutputUsdPerMillion":2}`. Hai mức giá là trần USD trên một triệu token mà gateway chấp nhận. Quản trị viên xác nhận model và trần chi phí trước khi bật. Ví và khóa OpenRouter riêng dùng cùng danh sách; việc chọn mô hình giữ nguyên nguồn thanh toán.

Ứng dụng lưu mô hình theo tài khoản và cuộc trò chuyện. Với hội thoại cũ, gateway tìm model ở lượt gần nhất có bản ghi sử dụng ví hoặc khóa riêng. Nếu chưa có bằng chứng, lượt văn bản kế tiếp dùng và lưu mặc định hiện tại. Khi một model đã ghim bị gỡ khỏi catalog, người dùng cần chọn model đang được cung cấp.

Trong catalog, đặt `managedLimits.trialPaused` thành `true` để dừng cả cấp lẫn chi credit dùng thử hiện hữu. Người có số dư trả phí đủ vẫn sử dụng được; khi mở lại, ngày hết hạn cũ vẫn áp dụng. `disabledMobileSkills` là danh sách ID ví dụ `["campaign-plan","draft-outreach"]`; gateway đọc lại ở mỗi request và kiểm trước khi gọi model. Người dùng có thể xem credit khả dụng và chi phí OpenRouter cá nhân đã ghi nhận/tạm giữ trong ngày UTC. Đây là số liệu gateway, hóa đơn nhà cung cấp là nguồn đối soát cuối.

Mục Phiên đăng nhập hiển thị phiên tài khoản do issuer xác minh. Thu hồi một phiên tác động tới bearer issuer và phiên ví liên kết. Phiên ví cũ thiếu liên kết issuer được thu hồi theo owner khi có yêu cầu thu hồi riêng; đăng xuất mọi thiết bị thu hồi phiên issuer và các phiên Mobile/ví email trên ledger này. Credential máy đã được cấp riêng cần đi qua quản lý installation. Cookie Mobile giới hạn tám giờ và người dùng xác minh lại email khi hết hạn. Tạm dừng ingress trước khi rollback sang code không hiểu cờ dừng trial hoặc không kiểm thế hệ phiên ví.

Phiên ví đăng nhập bằng email xác minh lại với issuer ở mỗi lần đọc hoặc ghi cần quyền, kể cả inference. Gateway giữ bearer issuer dưới dạng mã hóa, khóa giải mã đến từ secret của phiên ví. Lần nâng cấp yêu cầu đăng nhập email lại cho phiên ví cũ chưa có bearer mã hóa. Khi issuer gián đoạn, gateway tạm từ chối request và giữ phiên để người dùng thử lại. Thu hồi tại issuer có hiệu lực ở lần xác minh tiếp theo. Token do quản trị cấp và credential engine có cơ chế thu hồi riêng.

### Chuyển việc từ điện thoại đến máy tính

Tài khoản email OTP, sổ cái của ví và cổng OpenRouter phục vụ cả pilot mobile. Tác vụ văn bản chạy tại gateway. Khi gặp yêu cầu cần ứng dụng hoặc tệp trên máy, gateway kiểm tra máy nhận trước bước cấp ngân sách AI. Trong pilot nội bộ, áp dụng migration control-plane `0019_mobile_desktop_drafts.sql` và `0020_mobile_receiver_grants.sql` rồi đặt `STARTUPBOT_MOBILE_DESKTOP_HANDOFF=1` trên Worker tài khoản, gateway và ứng dụng desktop. Tắt cờ để dừng nhận yêu cầu mới; tác vụ dọn dẹp vẫn xóa các gói hết hạn.

Với Worker pilot riêng, module `cloudflare-pilot-handoff.mjs` dùng lại các handler cấp danh tính máy, mã hóa và biên nhận của control-plane. Bind Durable Object `PilotHandoff` vào **một instance cố định**, D1 riêng vào `DB`, và mã SHA-256 của email được mời vào `INVITED_EMAIL_HASH`. Tạo migration D1 bằng `node --input-type=module -e 'import {pilotHandoffSchema} from "./apps/ai-pilot/cloudflare-handoff-schema.mjs"; process.stdout.write(pilotHandoffSchema())'`. Chỉ áp dụng migration này cho database pilot mới. Cho Worker và desktop dùng cùng broker. Worker gửi các request `/v1/mobile-drafts*` và danh sách máy tới instance đó, còn issuer và gateway AI của mobile tiếp tục dùng cấu hình tài khoản hiện hữu. Chỉ chuyển các route do `isHandoff` hỗ trợ và kiểm tra Origin cho request từ trình duyệt. Desktop đặt `OMB_CONTROL_PLANE_URL` bằng origin của Worker pilot. Broker kiểm tra OTP, owner và phiên nhận với issuer. Khóa bí mật ECDH ở lại máy nhận.

1. Trên máy tính, đăng nhập cùng tài khoản, mở ô soạn **trống** trong chat riêng của bot và bấm **Nhận việc từ điện thoại**. Giữ cửa sổ đó hoạt động.
2. Trên mobile, gửi yêu cầu như “Đối chiếu sổ sách trong MISA”, hoặc chọn **Làm việc trên máy tính**. Một máy đang nhận sẽ được chọn tự động. Khi nhiều máy cùng nhận, chọn tên và mã đang hiển thị trên máy mong muốn.
3. Khi đúng máy xác nhận mở bản nháp, điện thoại báo đã nhận và giữ bản gốc. Đọc lại rồi bấm **Gửi** ở desktop để sử dụng quyền, công cụ và quy trình duyệt sẵn có. Mất mạng hoặc chưa có máy nhận thì vẫn dùng được chat văn bản. Hệ thống không xếp lịch tự chạy khi máy bật lại.

Worker kiểm tra phiên email và chủ sở hữu installation. Mỗi ô soạn mở khóa nhận riêng. Nội dung đi qua broker dưới dạng bản mã AES-GCM, khóa được dẫn xuất bằng ECDH P-256 và giữ trong bộ nhớ desktop. Mã yêu cầu giữ nguyên khi thử lại. Biên nhận hết hạn sau một ngày; gói tin hết hạn không đọc được qua API và được dọn theo cron. Biên nhận xác nhận đã mở bản nháp; kết quả MISA/Excel do desktop trả về sau khi thực thi.

### Chat đồng bộ theo tài khoản

Bật `STARTUPBOT_MOBILE_ACCOUNT_CHAT=1` ở gateway để iPhone và máy tính đọc cùng hội thoại sau khi đăng nhập. Khi cửa sổ đang hiển thị, danh sách hội thoại và nội dung mới được cập nhật tự động. Yêu cầu cần ứng dụng trên máy tính hiện một thông báo trong hội thoại và có thể đọc lại khi máy lên mạng. Khi đồng thời bật chuyển bản nháp và kỹ năng desktop, người dùng web có thể chọn **Chuyển bản nháp đến máy tính** ngay bên dưới thông báo. Trong ứng dụng native, thẻ lựa chọn hiện khi phiên hiện tại đã cho phép chuyển bản nháp. Dù chỉ có một máy, người dùng vẫn chọn đúng tên và mã phiên. Gateway kiểm tra lại máy đang nhận trước khi gửi gói mã hóa. Sau khi mất xác nhận, thử lại cùng yêu cầu chỉ đọc trạng thái của lần gửi trước. Dòng xác nhận trên điện thoại ghi nhận bản nháp đã mở; việc thực thi vẫn cần một lần nhấn **Gửi** trên desktop. Trong pilot Electron, đặt `STARTUPBOT_ACCOUNT_CHAT_ORIGIN` bằng origin HTTPS đã cấu hình trong `OMB_CONTROL_PLANE_URL` để mở chat tài khoản bằng phiên đăng nhập desktop hiện tại.

### Lời nhắc hằng ngày và trang Hôm nay

Trong phần lịch sử của web `/mobile`, người dùng đã đăng nhập có thể đặt tối đa 24 lời nhắc hằng ngày. Gateway lưu giờ địa phương cùng múi giờ IANA của trình duyệt. Bộ tính lịch Croner của dự án xử lý cả ngày chuyển giờ mùa hè. Cài dependency của workspace bằng `pnpm install --frozen-lockfile` khi triển khai tính năng này.

Mỗi 15 giây, gateway kiểm tra lịch đến hạn và ghi một biên nhận SQLite cho từng lời nhắc, kể cả khi điện thoại ngoại tuyến. Khi gateway hoạt động trở lại sau nhiều ngày, nó ghi một biên nhận cho mốc đến hạn đầu tiên bị bỏ lỡ rồi chuyển đến lần kế tiếp trong tương lai. Mỗi lời nhắc giữ tối đa 32 biên nhận. Xóa lời nhắc cũng xóa các biên nhận của nó. Việc xóa lịch sử chat có phạm vi riêng.

Web tải biên nhận và các phản hồi AI đã hoàn tất khi mở mục **Hôm nay và lời nhắc**, sau đó cập nhật mỗi 15 giây khi mục này đang hiển thị. Ngày được xác định theo lúc phản hồi hoàn tất. Các lượt cũ thiếu thời điểm hoàn tất và biên nhận bàn giao cho máy tính không xuất hiện trong danh sách hoàn tất. API native `GET /api/today?since=<epoch_ms>` dùng cấu trúc TodayReport hiện có và bổ sung mảng `reminders`; số routine đã chạy và ước lượng thời gian tiết kiệm chỉ tính khi có bằng chứng. Lời nhắc không khởi chạy Routine AI, không sử dụng ví và không gửi push khi ứng dụng đóng.

Trên iOS và Android standalone, mở **Cài đặt → Hôm nay và lời nhắc** để xem phản hồi đã hoàn tất trong ngày địa phương, các lời nhắc đã ghi nhận và lần hẹn tiếp theo. Ứng dụng đọc lại mỗi 15 giây khi màn hình đang mở. Cả ba thao tác tạo, sửa và xóa gửi tài khoản cùng phiên bản danh sách vừa xem qua `POST /api/reminders/create`, `POST /api/reminders/update` và `POST /api/reminders/remove`. Khi máy chủ trả `canEdit: true`, người dùng có thể sửa tên, giờ và múi giờ. Nếu chưa xác nhận được thay đổi, hãy mở lại mục sửa của lời nhắc còn tồn tại để so bản nháp với lịch hiện tại và xác nhận lại. Bản nháp chỉ giữ trong màn hình này.

Khi sửa, gateway ghi nhận mốc cũ đã đến hạn trước khi áp dụng lịch mới. Đổi tên vẫn giữ tên gốc trên biên nhận cũ. Bảng bổ sung lưu tên gốc khi cần và tự dọn cùng biên nhận. Mặc định máy chủ ẩn và từ chối sửa. Chỉ đặt `STARTUPBOT_MOBILE_REMINDER_EDITING=1` và khởi động lại sau khi cập nhật tất cả tiến trình gateway. Tránh hạ cấp về phiên bản cũ sau lần sửa đầu tiên vì phiên bản cũ đọc tên hiện tại cho mọi biên nhận.


### Hợp đồng thử nghiệm OpenAI trực tiếp

`mobile-openai-direct.mjs` chỉ xử lý dữ liệu trong bộ nhớ. Không có route, kết nối tài khoản, khóa API, thao tác mạng, mục chọn model hay thay đổi sổ tiền. Không có biến môi trường bật gửi. Chỉ cấu hình nội bộ có `enabled: true` mới tạo được hợp đồng. Đây là chat văn bản qua [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create), không chạy Codex hay dùng đăng nhập ChatGPT.

- Máy chủ chọn một model cụ thể và giới hạn đầu ra. Tên model trả về phải khớp chính xác. Không tự đổi bí danh, engine, khóa hoặc bên thanh toán. Phạm vi thử nghiệm chỉ có khóa cá nhân.
- `openAITextFingerprint` ràng buộc nội dung, tài khoản, bằng chứng phiên, hash khóa, hội thoại, mã lượt, model và hash chính sách. Các giá trị này phải do máy chủ xác định. Fingerprint không phải bằng chứng đăng nhập, quyền chi hay cơ chế chống gửi trùng.
- `openAITextContract` kiểm tra lại fingerprint đã cấp trước khi tạo nội dung yêu cầu. Mỗi lượt cần một bộ đọc riêng. Đưa từng trường dữ liệu SSE đã tách khung vào `accept`. Chỉ coi kết quả hoàn tất khi có lý do kết thúc, thống kê token và `[DONE]`. Khi lỗi, hủy hoặc mất luồng, bỏ bộ đọc. Không gửi lại tự động. [OpenAI có thể không gửi thống kê cuối khi luồng gián đoạn](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create#stream_options).
- Kết quả luôn để phí chưa xác minh. Token cache và suy luận là phần trong tổng tương ứng. Thiếu phân loại được ghi là chưa biết. Chỉ nhận số token viết dạng số nguyên JSON không âm trong miền an toàn, không có dấu thập phân hay số mũ. Từ chối thống kê âm thanh hoặc dự đoán khác 0 và cấu trúc phân loại chưa hỗ trợ. Không áp dụng phí hay tra generation của OpenRouter cho OpenAI.

Trước khi nối vào app, cần lưu ràng buộc lượt và dự phòng nguyên tử trong sổ chung, kiểm lại phiên và khóa ngay khi cho phép gửi, chặn trùng giữa các nguồn tiền, hỗ trợ Stop và phục hồi sau khi tiến trình dừng. Cần xác minh chính sách giá theo model, loại token và mức dịch vụ, cùng cách đối soát khoản chưa rõ. Lớp vận chuyển phải cố định đích, chặn chuyển hướng, giới hạn thời gian và kích thước từ trước khi tách khung, bảo vệ khóa và không ghi nội dung yêu cầu vào log. `store:false` không phải cam kết về mọi hoạt động lưu giữ dữ liệu của nhà cung cấp.

Kiểm thử bằng `pnpm exec vitest run scripts/testing/mobile-openai-direct.test.mjs`. Fixture chỉ dùng sự kiện tổng hợp.

### Bộ gửi thử nghiệm cho OpenAI trực tiếp

`mobile-openai-transport.mjs` dùng hợp đồng trên. Không có route, cấu hình triển khai, giao diện hay đường thanh toán gọi bộ gửi này. Không truyền khóa thật. Kiểm thử bằng `pnpm exec vitest run scripts/testing/mobile-openai-transport.test.mjs` với dữ liệu và HTTP giả.

Hàm yêu cầu cấp rõ hàm HTTP, tín hiệu hủy và callback nhận từng phần văn bản. Không mặc định dùng mạng. Nếu sau này truyền HTTP thật, một lần gọi có thể phát sinh phí. Mỗi lần gọi kiểm lại fingerprint và hash khóa, chỉ yêu cầu một POST tới Chat Completions của OpenAI, cấm chuyển hướng và không thử lại. Lớp HTTP được cấp phải tuân thủ các tùy chọn này, không tự gửi lại, không ghi khóa hoặc nội dung vào log. Không chuyển callback, khóa hay cấu hình cho máy khách.

Thời hạn tối đa 90 giây gồm cả lúc chờ callback. Bộ đọc giới hạn dữ liệu nhận từ HTTP ở 2 MiB, mỗi khung ở 192 KiB và chỉ nhận tập con SSE dùng dòng dữ liệu, bình luận, LF hoặc CRLF. Bộ giải mã giới hạn văn bản đầu ra ở 128 KiB. Đây là giới hạn tại bộ đọc, không khống chế bộ nhớ nội bộ của HTTP hay buộc nhà cung cấp ngừng tính phí. Hàm gọi `onDelta(event, signal)` với cùng tín hiệu tổng hợp mà HTTP nhận, bao gồm hủy từ bên gọi và hết thời hạn nội bộ. Callback phải kiểm lại phiên và `signal.throwIfAborted()` sau mỗi `await`, ngay trước khi hiển thị hoặc lưu dữ liệu. Không thể cưỡng bức dừng một callback bỏ qua tín hiệu. Lỗi sau khi bắt đầu gửi luôn trả trạng thái chưa rõ. Không tự hoàn dự phòng, thử lại hay chuyển nguồn thanh toán. Thành công cũng chưa xác minh được phí.

Fingerprint không phải khóa chống gửi trùng. Đường sản phẩm vẫn cần kiểm quyền và giữ dự phòng trong giao dịch bền vững trước khi gọi, ghi generation theo lượt, xử lý đăng xuất, hủy, mất kết nối, khởi động lại và đối soát chi phí riêng cho OpenAI.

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

This review depends on the integrated reminder, excerpt, model and AI schedule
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
private chat, excerpts, reminders, schedules and gateway sessions, and preserves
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
* Inbox has separate identity and storage. Never join by email or cascade a room
  owner deletion through other members' posts. Review memberships, saved copies,
  files and continuing shared rights.
* Resolve holds, credit, subscriptions, refunds and disputes. Review retained
  accounting fields for minimization and revoke remote keys when safe. No store
  cancellation or retention deadline is implied. Review providers and backups.

[OpenMausBot's published guidance](https://github.com/milind-soni/OpenMausBot/blob/f146eefbcc51e51c776625180c288b33c8b84a3f/docs/ios-privacy.md#L93-L113)
separates privately verified hosted requests from local computer data. Its
support channel does not operate this fork.

### Phạm vi bản nháp riêng trên thiết bị

Gateway thử nghiệm trả `account`, `historyGeneration` và `threadInstance` cùng trang tin nhắn đã xác thực ở `GET /api/threads/:id/messages`. Có thể dùng `?limit=1` để kiểm tra lại. Mã phiên bản hội thoại được cấp khi đọc lần đầu, lưu cùng cơ sở dữ liệu và bị xóa khi xóa hội thoại. Tạo lại cùng ID công khai sẽ nhận mã khác. Mã này không thay thế xác thực.

Ứng dụng phải gắn bản nháp với kết nối, tài khoản, ID hội thoại và phạm vi gốc. Chỉ hiện lại sau khi xác nhận đủ các trường và đúng phiên đang dùng. Khi gửi bản nháp, gọi `POST /api/bots/:id/scoped-messages` với ba trường gốc bên cạnh `threadId`, `sendId`, `text` và tùy chọn model. Không gắn phạm vi mới cho nội dung cũ. Khi thiếu thông tin, mất kết nối, đổi phiên hoặc gateway từ chối, không tự chuyển sang tuyến gửi cũ. Tuyến cũ vẫn dùng được cho ứng dụng cũ và không bảo vệ bản nháp đã lưu. Tuyến mới từ chối chuyển tự động sang desktop kiểu cũ.

Trước phát hành cần ghép và kiểm lại trên nhánh có xóa lịch sử, chọn model và đối soát. Dừng nhận lượt, chờ xử lý xong và thay toàn bộ worker trước khi bật phía ứng dụng. Không dùng lẫn phiên bản. Khi quay lui hoặc khôi phục bản sao lưu, vô hiệu hóa bản nháp đã lưu trước khi cho phép khôi phục nội dung. Bản sao SQLite có thể chứa định danh cũ.

### Mobile request IDs across payers

Drain all older writers before switching. The gateway checks existing owner-scoped wallet requests, personal usage and rejected attempts under the admission and reservation locks. Alternate UUID spellings conflict, including legacy mixed-case records. Other request IDs retain exact matching. A retry still needs the original payer and the existing retry checks. Deleting chat history does not release accounting IDs.

No billing rows are rewritten. Investigate any pre-existing collisions separately and retain the accounting evidence. A snapshot missing those rows cannot enforce this history. Keep personal access disabled pending reconciliation and restore checks. This guard does not authorize mixed-version writers or a rollout.

Native wallet confirmations use a fresh request ID for each offer. Refresh outstanding cards after upgrading. Older wallet confirmations without a nonce expire and cannot authorize a switch. The gateway consumes the exact offer inside admission, including its pinned personal key and model price limits. The switch applies to the conversation once admitted, even if dispatch subsequently fails.

Mobile sends recheck the local gateway session at reservation and immediately before provider dispatch. Managed key provisioning may already have started. Revocation after the final check can race the network call. An already submitted request can finish and incur cost. These checks do not establish synchronous revocation at an external identity provider.
