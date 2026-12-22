# Vận hành AI V1 trên môi trường thử riêng

Chưa cho phép bán thật. Máy chủ từ chối cấu hình live. Không dùng dữ liệu, khóa hay thẻ thật của khách. Chỉ thao tác trong workspace thử và Paddle Sandbox. Không dùng lệnh pilot trên sổ thương mại.

## Danh mục theo workspace

Khi khởi tạo sổ mới, các gói dùng danh mục động (trường models lưu một phần tử "*"). Bỏ trường managedModels trong cấu hình mới. Máy chủ đọc danh mục OpenRouter và chính sách workspace. Khách tự chọn model. Giá hiển thị theo USD cho một triệu token đầu vào và đầu ra. Các mục không hỗ trợ chat, thiếu giá hoặc ngoài gói được đánh dấu chưa khả dụng. Máy chủ xác minh endpoint cụ thể khi gửi và dừng nếu thiếu đường chạy phù hợp.

Giữ nguyên phiên bản hợp đồng đã lưu. Với sổ cũ, quản trị viên có thể chọn tất cả mô hình tương thích và xuất bản phiên bản gói mới cho đăng ký mới. Cấu hình managedModels tường minh duy trì chế độ thử nghiệm cũ với các phiên bản OpenAI cố định. Chính sách workspace vẫn có hiệu lực. Đối chiếu danh mục, giá, trần khóa, hạn mức 5 giờ và tuần trước khi bật thử.

Mỗi yêu cầu giữ trước khoản tối đa theo giá model, bao gồm cả phần ghi cache có giá cao hơn. Model miễn phí vẫn giữ tạm một phần triệu USD để kiểm soát số yêu cầu, hoàn lại khi biên lai xác nhận chi phí bằng 0. Nếu phiên bản hoặc nhà cung cấp trên biên lai khác với lúc gửi, giữ khoản tạm tính để đối soát. Không đổi model tự động.

Với lịch mới, chọn model trước khi xem báo giá. Mỗi lần chạy phải nằm trong trần đã duyệt. Nếu model bị gỡ hoặc mức tạm giữ vượt trần, hệ thống dừng lần chạy. Lịch đã lưu giữ nguyên lựa chọn của người dùng.

## Theo dõi từng khách trên OpenRouter

Ở dịch vụ Live, mỗi kỳ có hiệu lực của một thuê bao đã thanh toán có một khóa riêng. Thông báo đã xác minh kích hoạt đối soát ngay. Khi xác nhận giao dịch hoàn tất và thuê bao đang hoạt động, hệ thống tự yêu cầu cấp khóa cho đúng kỳ. Tiến trình quét mỗi 5 giây để xử lý các kỳ chưa có khóa sau gián đoạn. Không đợi OpenRouter để xác nhận đã nhận thông báo thanh toán. Tin nhắn đầu có thể cấp trước và dùng chung kết quả với tiến trình này. Khóa mang tên ngẫu nhiên, hết hạn vào cuối kỳ và không tự đặt lại theo tháng. Kỳ gia hạn nhận khóa mới. Khách không nhận khóa của máy chủ.

### Sáu gói tính theo 80% giá tháng

| Gói | Giá tháng USD | Ngân sách OpenRouter USD | Trần khóa thử 1/100 USD |
|---|---:|---:|---:|
| Starter | 10 | 8 | 0,08 |
| Plus | 20 | 16 | 0,16 |
| Pro | 50 | 40 | 0,40 |
| Super | 100 | 80 | 0,80 |
| Max | 200 | 160 | 1,60 |
| Ultra | 500 | 400 | 4,00 |

Bảng trên dùng cho vận hành nội bộ. Trong **Danh mục gói**, nhập giá USD và mã giá tháng mới đã tạo trên đúng sản phẩm Paddle. Xem ngân sách, chi phí dự tính và phần còn lại trước khi xác nhận. Máy chủ kiểm tra giá và tính ngân sách bằng số cent nhân với 8.000, ra phần triệu USD. Nếu giảm giá xuống dưới giới hạn ngày hoặc tuần đã đặt riêng, điều chỉnh các giới hạn đó trước. Mỗi lần xuất bản tạo phiên bản mới, chỉ áp dụng cho hợp đồng mới. Muốn quay lại mức cũ, tạo mã giá mới với số tiền cũ. Không sửa trực tiếp các phiên bản đã xuất bản.

Đợt đầu bắt đầu cùng kỳ đã trả, đợt sau bắt đầu mỗi 168 giờ. Trong kỳ 30 ngày, Pro được khoảng 9,33 USD mỗi đợt đủ 7 ngày và khoảng 2,67 USD cho 2 ngày cuối. Phần chưa dùng không cộng dồn. Máy chủ chia chính xác tới phần triệu USD, tính cả các khoản giữ chờ đối soát. Tất cả thiết bị dùng chung hạn mức. Giới hạn 5 giờ riêng của Plus cũ chỉ áp dụng cho phiên bản cũ.

**Nâng cấp**. Dùng đủ sáu mục như mẫu bên dưới. Nếu đã có giá hay hợp đồng cũ, giữ nguyên product và price gốc cho plus, super, ultra và thêm commercialPrice chứa mã giá mới vào từng mục đó. Máy chủ giữ nguyên điều khoản, giá riêng, lần gia hạn và đơn chờ theo phiên bản đã chốt. Sổ mới có thể dùng trực tiếp price mới. Khi chỉ có ba mục cũ, máy chủ duy trì danh mục ba gói. Sau khi chuyển sang sáu gói, luôn giữ đủ sáu mục. Kiểm tra lại trạng thái mở bán, mô hình và chính sách giới thiệu, nhất là ba gói nhỏ có thể lỗ khi trả 10% hoa hồng.

Nếu sổ đã dùng sáu gói với Max 500 USD và Ultra 200 USD, giữ nguyên mã giá gốc trong cấu hình Paddle. Dùng chức năng đổi giá để công bố mã giá mới trên đúng sản phẩm trước khi chuyển phiên bản. Máy chủ giữ giá riêng đã công bố và trạng thái mở bán theo mã gói. Khi khởi động, máy chủ tạo một phiên bản danh mục mới cho các đơn mới. Các lần gia hạn vẫn dùng điều khoản đã chốt. Với Dodo, làm theo [hướng dẫn chuyển giá](DODO.md#pricing-changes-and-migration).

Trước khi nâng cấp hãy sao lưu và kiểm tra khôi phục trên bản sao. Nếu phải quay lui sau khi đã có đơn theo chính sách mới, dừng bán và cấp khóa, giữ máy chủ tương thích với phiên bản mới để xử lý giao dịch và đối soát. Không mở sổ mới bằng phiên bản chỉ hiểu danh mục cũ.

Trong Quản trị thuê bao, chọn **Xem tất cả tài khoản trong kỳ**. Dùng **Xem thêm** để xem tiếp hoặc tìm chính xác theo tài khoản, hóa đơn, giao dịch, đơn hàng, thuê bao hoặc tên khóa OpenRouter. Mỗi thẻ có tiền đã dùng, tạm giữ, trần OpenRouter và tên để đối chiếu. **Đối soát OpenRouter** đọc trực tiếp trần, mức dùng và trạng thái từ nhà cung cấp. Mức dùng có thể cập nhật chậm và khác sổ do làm tròn từng lượt. Không tự giảm khoản đã ghi sổ. Hạn mức cá nhân và các cửa sổ thời gian có thể dừng yêu cầu sớm hơn trần khóa.

Khi trần sai, thiếu xác nhận tạo khóa hoặc có khoản chưa rõ, tạm dừng tài khoản liên quan và đối soát. Không xóa bản ghi để tạo lại khóa. Với khóa ở trạng thái đang tạo, chỉ dùng phục hồi khi có đúng một tên khớp trong workspace. Khóa chưa xác nhận sẽ được tắt. Kiểm tra cấp quyền mô hình, thời hạn, nguồn vốn và số liệu trước khi tiếp tục phục vụ.

Môi trường thử không chạy nền để tạo khóa ngoài ý muốn. Có thể hạ riêng từng trần bằng cấu hình `"sandboxKeyLimits":{"starter":80000,"plus":160000,"pro":200000,"super":200000,"max":200000,"ultra":200000}`, tính bằng phần triệu USD. Cấu hình này chỉ áp dụng khi tạo khóa thử mới, không đổi danh mục hay giá thuê bao. Mỗi giá trị phải là số nguyên từ 1 đến 200000. Cung cấp đủ các mã gói đang có trong danh mục. Dịch vụ thử giữ trần 0,20 USD mỗi khóa và 0,60 USD tổng cộng. Bốn trần thử lớn hơn trong bảng chỉ dùng trong bài kiểm tra nhà cung cấp tách riêng. Không dùng trường này trên Live.

## Chuẩn bị

1. Trong [OpenRouter Workspaces](https://openrouter.ai/workspaces), chọn StartupBot AI V1 Staging. Kiểm tra Lifetime 1 USD, không tự nạp, ghi UUID workspace trong Settings. Trong Guardrails chọn StartupBot AI V1 staging drafts. Kiểm tra chính sách model và nhà cung cấp theo cấu hình thử. Danh sách cho phép rỗng áp dụng cho tất cả mục tương thích. Lấy UUID cuối đường dẫn. Không thay chính sách workspace mặc định.
2. Vào [Management keys](https://openrouter.ai/settings/management-keys), tạo khóa giới hạn ở workspace thử cho máy chủ, chỉ cấp quyền quản lý khóa, xem chính sách và gán chính sách cần thiết. Nếu giao diện chỉ cấp quyền toàn tổ chức, dừng để chủ tài khoản cân nhắc. Dùng kho bí mật của máy chủ. Không chụp màn hình, không gửi khóa qua chat. Nếu mất phản hồi tạo khóa, đối chiếu danh sách trước khi làm tiếp.
3. Đăng nhập [Paddle Sandbox](https://sandbox-vendors.paddle.com/). Trong Developer tools, Authentication tạo API key sandbox cho sản phẩm, giá, khách hàng, giao dịch, đăng ký, đọc điều chỉnh, đọc cấu hình thông báo và tạo phiên portal. Tạo client-side token thử riêng. Đặt default payment link ở đường dẫn /checkout trên tên miền HTTPS thử đã được chấp nhận. Tạo notification destination tại /webhooks/paddle. Chọn các sự kiện giao dịch, đăng ký, khách hàng và điều chỉnh trong danh sách hiện hành. Chọn nguồn platform, phiên bản API 1, tắt dữ liệu nhạy cảm. Tách riêng simulator. Ghi lại ID ntfset của đích thông báo. Lưu endpoint secret, giữ nguyên byte gốc qua proxy.
4. Cài Node 24.2+ trên máy POSIX. Dùng một tiến trình, ổ cục bộ bền vững, quyền thư mục 0700, bản sao lưu mã hóa ở nơi riêng. Chỉ chuyển tiếp HTTPS tới 127.0.0.1:8719. Hạn chế truy cập staging, giới hạn tần suất gửi OTP, cho phép Paddle gửi webhook đã ký. Không ghi header, cookie, request body hay URL portal vào log.
5. Tạo riêng ba tài khoản thử bằng dịch vụ tài khoản StartupBot và xác nhận email. Lấy ID bất biến từ quản trị tài khoản. Cấu hình người quản trị riêng. Không thêm email thay ID.

## Cấu hình

Chạy trong thư mục chứa tài liệu này. Dùng trình quản lý bí mật để đưa PADDLE_API_KEY, PADDLE_WEBHOOK_SECRET, OPENROUTER_MANAGEMENT_KEY và STARTUPBOT_AI_ENCRYPTION_KEY (32 byte ngẫu nhiên mã hóa base64, lưu bền vững) vào môi trường của dịch vụ. Không tạo lại khóa mã hóa mỗi lần khởi động. Không ghi các giá trị này vào Git, cấu hình trình duyệt hay lịch sử shell.

```sh
umask 077
export PADDLE_ENVIRONMENT=sandbox
export AI_CONFIG="$HOME/.startupbot-staging/config.json"
export AI_AUTHORITY="$HOME/.startupbot-staging/authority"
export AI_EXPORT="$HOME/.startupbot-staging/export.sqlite"
mkdir -p "$HOME/.startupbot-staging"
node sandbox-catalog.mjs create
node sandbox-catalog.mjs
```

Đối chiếu kết quả hai lần. Script chỉ tạo mục còn thiếu khi có đối số create, dừng nếu tên, giá, thuế hoặc số lượng không khớp. Nếu mạng lỗi, kiểm tra dashboard và chạy chế độ đọc trước. Mẫu AI_CONFIG chỉ chứa thông tin không bí mật, thay toàn bộ giá trị ví dụ và dùng sáu mục từ script.

```json
{
  "environment":"sandbox",
  "origin":"https://staging.example.org",
  "accounts":"https://accounts.example.org",
  "workspace":"UUID", "guardrail":"UUID",
  "admin":"ID-quan-tri", "owners":["ID-1","ID-2","ID-3"],
  "clientToken":"test_PUBLIC", "notification":"ntfset_...",
  "starter":{"product":"pro_...","price":"pri_..."},
  "plus":{"product":"pro_...","price":"pri_..."},
  "pro":{"product":"pro_...","price":"pri_..."},
  "super":{"product":"pro_...","price":"pri_..."},
  "max":{"product":"pro_...","price":"pri_..."},
  "ultra":{"product":"pro_...","price":"pri_..."}
}
```

```sh
node check-staging.mjs initial
node service.mjs init-empty
node check-staging.mjs
node service.mjs serve
```

Chỉ dùng init-empty đúng một lần cho môi trường chưa có lịch sử. Khi khởi động lại chỉ chạy serve. Kiểm tra /health và đăng nhập bằng tài khoản quản trị. Các nút checkout, provision và inference bắt đầu ở trạng thái dừng. Xác nhận đúng tên thao tác và đối tượng. Không bật nếu chưa kiểm tra giới hạn, nguồn tiền và chính sách. Bật checkout trước, xác minh giá, thuế và thông báo đã ký, sau đó bật provision và inference. Không đổi giá bản v1. Gói mới phải có phiên bản mới, được duyệt và đối chiếu Paddle trước khi sử dụng.

## Nghiệm thu và sự cố

- Mỗi tài khoản mua đúng một gói bằng [phương thức thử Paddle](https://developer.paddle.com/concepts/payment-methods/credit-debit-card/). Xác minh ID giao dịch trong dashboard, thông báo completed, kỳ, giá và hạn mức. Kiểm tra $15, $70 và $150 với danh mục mới. Không coi chuyển trang là thanh toán. Nếu còn chờ hãy bấm Cập nhật.
- Gửi bản nháp ngắn không có dữ liệu khách. So sánh từng khóa với Activity, chi phí và lịch sử nội bộ. Kiểm tra hai tài khoản còn lại không đổi. Sau đó thử đổi mô hình. Mỗi khóa tối đa $0,20, cả sổ thử tối đa $0,60. Không khởi tạo sổ mới để vượt giới hạn. Kiểm tra phí đang chờ trong Activity trước khi kết luận.
- Hủy ở cuối kỳ, đổi gói kỳ sau, kiểm tra gia hạn thành công và thất bại, hoàn toàn phần, một phần và tranh chấp. Đối chiếu [Paddle webhooks](https://developer.paddle.com/webhooks/about/how-webhooks-work/) và [chữ ký](https://developer.paddle.com/webhooks/signature-verification/). Ghi riêng bằng chứng simulator. Mở mục Hoàn tiền và tranh chấp để đối chiếu mã giao dịch, số tiền sau điều chỉnh, hoa hồng đủ điều kiện và số đã chi. Khi còn tranh chấp, chờ duyệt, thiếu bằng chứng hoặc đã hoàn hết, giữ khóa kỳ đó. Khi Paddle từ chối hoặc đảo giao dịch điều chỉnh và số tiền đã khớp, hệ thống khôi phục kỳ cũ, giữ nguyên số đã dùng. Nếu hoàn một phần, chỉ chọn giữ nguyên hạn mức khi đã duyệt chi phí còn lại và quyền lợi bằng văn bản. Cần duyệt lại hoa hồng. Ước tính lợi nhuận tạm ẩn khi chưa đối soát phí điều chỉnh. Chưa duyệt trả hoa hồng thật.
- Khi chi phí bất thường, dừng inference và provision, dừng checkout nếu cần. Yêu cầu đã gửi có thể vẫn tính phí. Tạm dừng owner theo ID hoặc model theo ID mô hình. Dùng disable theo mã giao dịch để vô hiệu hóa đúng khóa đã xác minh. Dùng recover cho lần tạo mất phản hồi. Không tìm thấy hoặc có nhiều kết quả thì giữ nguyên trạng thái chờ. Không xóa khóa khác. Dùng reconcile theo mã generation đã lưu. Không tự trả lại tiền giữ khi thiếu bằng chứng.
- Đổi khóa quản trị bằng cách tạo khóa thay thế đúng phạm vi, thay trong kho bí mật, chạy kiểm tra đọc rồi thu hồi khóa cũ. Khi nghi ngờ lộ khóa suy luận, dừng và vô hiệu hóa ngay. Chưa có luồng cấp lại tự động. Chưa đổi khóa mã hóa nếu chưa có quy trình mã hóa lại và kiểm tra phục hồi với cả hai phiên bản khóa.
- Dừng sạch bằng SIGTERM, chờ tiến trình thoát rồi sao lưu AI_EXPORT và giữ khóa mã hóa riêng. Nếu bị ngắt, giữ nguyên AI_AUTHORITY, đổi AI_EXPORT sang đường dẫn **chưa tồn tại** và chạy node service.mjs recover-interrupted. Nếu chỉ mất bản xuất, dùng restore-new với đường dẫn mới. Hai lệnh đều dùng sổ gốc còn nguyên. Mất sổ gốc phải đóng dịch vụ và đối chiếu lại theo DESIGN.md, không khôi phục bản cũ để tiếp tục chi tiêu.
- Trước khi bán cần duyệt merchant, sản phẩm, miền, chính sách hoàn tiền, hỗ trợ, quyền riêng tư, điều khoản mô hình, chi phí thật, môi trường live riêng, kiểm tra bản ký và ủy quyền rõ số tiền giao dịch thật. Không có lệnh mở bán trong phiên bản này.

## Chính sách giới thiệu trong bản thử

Vào Quản lý thử nghiệm → Chính sách giới thiệu. Một kỳ là chỉ lần đầu, từ hai kỳ trở lên tính cả gia hạn trong số kỳ đã chọn. Kỳ không đủ điều kiện vẫn tính vào thời hạn. Mặc định 10% trước thuế, kỳ đầu, chờ 30 ngày, duyệt thủ công và chưa cho ghi nhận phương thức chi nào. Điều chỉnh ngày chờ, các gói, yêu cầu rà soát, ngưỡng theo cent USD và phương thức rồi xác nhận lưu. Phiên bản mới áp dụng cho lượt xác nhận mới. Hệ thống chặn phương thức đã tắt kể cả cho đợt cũ.

Trong phần quản trị thử nghiệm, mở **Duyệt hoa hồng**. Danh sách chờ xếp theo ngày đến hạn từ cũ đến mới. Dùng **Xem thêm** để xem tiếp. Kiểm tra mã giao dịch, người nhận, phiên bản chính sách, doanh thu đủ điều kiện và hoa hồng trước khi duyệt từng khoản. Nếu số liệu thay đổi, tải lại và đối chiếu lại trước khi xác nhận.

Để ghi nhận đợt chi mô phỏng, lọc **Đã duyệt**, chọn các khoản cùng người nhận và cùng phiên bản chính sách. Kiểm tra tổng, chọn **Ghi nhận tiền đã chuyển bên ngoài**, nhập phương thức, tổng cent USD và mã tham chiếu duy nhất. Không ghi số tài khoản ngân hàng vào mã tham chiếu. Lệnh không chuyển tiền. Khi có hoàn tiền hoặc tranh chấp, khoản chưa chi bị giữ, khoản đã ghi chi chuyển sang cần xem xét thu hồi và giữ nguyên lịch sử.

## Phiên bản gói

Trong Quản lý thử nghiệm, mở Danh mục gói. Kiểm tra tên, trạng thái bán, mô hình và giới hạn trước khi lưu. Giữ một yêu cầu đồng thời trong giai đoạn nghiệm thu. Giới hạn bổ sung là chi phí USD trong 24 giờ gần nhất hoặc đợt 7 ngày hiện tại, gồm cả khoản đang giữ. Để trống để giữ các giới hạn mặc định. Mỗi lần lưu thêm một phiên bản và ghi người thao tác. Muốn quay lại thì nhập lại thông số cũ thành phiên bản mới.

Hợp đồng giữ phiên bản tại thời điểm tạo đơn cho cả gia hạn và đổi gói. Tạm dừng bán chặn đơn mới và chuyển vào gói. Lệnh này không hủy đường dẫn Paddle đã phát hành. Dùng nút dừng mô hình khi cần chặn cho mọi phiên bản. Cloud vẫn tắt.

Trong **Đổi giá và hạn mức cho khách mới**, thử giá và hạn mức trước khi tạo mã giá. Mở **Thử chi phí và mức sử dụng** để thay đổi giả định phí nạp, đổi tiền, máy chủ và hỗ trợ. Các giả định chỉ dùng trên trang đang mở. Dù thử chi phí nào, thông tin lưu chỉ gồm gói, mã giá, giá và hạn mức mới.

Mỗi mức sử dụng làm tròn chi phí lên cent. Mô phỏng một kỳ trước thuế với 10% hoa hồng, phí [Paddle](https://www.paddle.com/pricing) 5% + 0,50 USD và phí nạp [OpenRouter](https://openrouter.ai/pricing) 5,5% hoặc 8%. Khoản hoàn toàn bộ giả định không còn hoa hồng phải trả, vẫn mất phí giao dịch và đã dùng hết AI. Đối chiếu phí thực tế, thời điểm nhận tiền và hoa hồng đã chi trước khi mở bán. Bảng tính không thay thế số liệu đối soát.

Để thay đổi giá cho khách mới, tạo một mã giá tháng USD mới trên đúng sản phẩm Paddle. Trong **Danh mục gói**, mở **Đổi giá và hạn mức cho khách mới**, nhập mã giá, giá và hạn mức rồi bấm **Xác nhận riêng giá và hạn mức**. Không ghi đè mã giá gốc trong tệp cấu hình. Giữ giá cũ khi còn đơn, thuê bao hoặc quyền chuyển gói cần đến giá đó. Nếu phải hoàn tác, tạo mã mới với giá trước đó rồi lưu thành phiên bản tiếp theo. Kiểm tra lại cả bảng VND.

Khi nâng cấp sổ cũ đã có hợp đồng USD hoặc giá thay thế, mở lần đầu bằng cấu hình có đủ ba mã sản phẩm và ba mã giá gốc đã đối chiếu với hồ sơ triển khai ban đầu. Giá gốc không thể suy ra chỉ từ giá mới nhất. Nếu không còn cấu hình gốc, dừng triển khai và đối chiếu lịch sử Paddle trước khi tiếp tục. Lệnh kiểm tra chỉ đọc không ghi mã vào sổ.

Dịch vụ lưu các mã gốc trong bảng ai_paddle_base của cùng sổ. Với sổ mới, lần đặt đơn hoặc công bố giá đầu tiên thành công sẽ lưu chúng trong cùng giao dịch. Dù cấu hình về sau trỏ tới mã giá đã từng công bố của cùng gói, các hợp đồng cũ vẫn dùng đúng giá của phiên bản đã chốt. Mã sản phẩm khác hoặc mã giá lạ khiến kiểm tra dừng với paddle_mapping. Khôi phục tệp cấu hình đúng từ bản sao đã đối chiếu, giữ nguyên sổ và chạy lại kiểm tra.

Website chỉ được mời đăng nhập mua gói khi dịch vụ trả về publicCheckout bằng true tại /plans. Trạng thái này yêu cầu Live, mở đăng ký cho tài khoản xác minh, cả ba công tắc hoạt động và ít nhất một gói còn bán với mô hình khả dụng. Máy chủ kiểm tra lại khi khách chọn mua. Không tạo đơn từ liên kết website.

Khi mở lại thanh toán, dịch vụ đối chiếu từng giá đã công bố trong sổ với Paddle. Nếu bảng giá thay đổi giữa lúc kiểm tra, tải lại danh mục và xác nhận lại. Khi dịch vụ đã dừng sạch, chạy `node deployment.mjs check-only` hoặc `node check-staging.mjs` với đúng AI_AUTHORITY và AI_EXPORT. Đối chiếu `revision` với phiên bản đã công bố. Hai lệnh giữ khóa độc quyền để đọc sổ gốc đã đối chiếu bản xuất, không thay đổi sổ. Khi dịch vụ đang chạy, dùng kiểm tra trong quản trị. Không dừng dịch vụ đang nhận đơn chỉ để dùng lệnh này.

Chỉ trước khi tạo sổ lần đầu, dùng `node deployment.mjs check-only initial` hoặc `node check-staging.mjs initial` để kiểm tra giá gốc. Kết quả khi đó có `revision: null`. Không dùng chế độ này để thay thế kiểm tra sổ lỗi hoặc thiếu. Phiên bản cũ của hai lệnh chỉ kiểm tra giá gốc, kể cả khi có sổ.

## Sử dụng gói trên thiết bị đã đăng nhập

Chỉ dùng trên máy chủ thử tách biệt. Chuẩn bị riêng hai cặp đường dẫn sổ cho dịch vụ mobile và thương mại. Giữ nguyên quy trình khởi tạo của từng dịch vụ. Dùng cùng địa chỉ xác minh tài khoản HTTPS trong AI_CONFIG.accounts và STARTUPBOT_PILOT_ACCOUNT_ORIGIN. Tách tên miền STARTUPBOT_MOBILE_ORIGIN và AI_CONFIG.origin. Sao lưu cả hai sổ trước khi kết nối. Lần đầu gắn địa chỉ xác minh phải đối chiếu với lịch sử đăng nhập của sổ cũ.

Đặt STARTUPBOT_COMMERCIAL_SANDBOX=1 và AI_COMMERCIAL_PORT=8719 cho tiến trình node apps/ai-pilot/server.mjs serve của mobile, kèm biến thương mại như trên. Tiến trình này mở luôn dịch vụ thương mại ở cổng riêng. Không chạy thêm service.mjs serve cùng sổ. Nếu tắt cờ, giao diện mobile trở về các lựa chọn trước đây. Đặt hai cổng sau HTTPS đúng miền tương ứng. Không đưa biến khóa thương mại vào cấu hình pilot hay trình cài. Dừng bằng SIGTERM và kiểm tra hoàn tất cả hai bản xuất.

Đăng nhập bằng tài khoản đã có gói, mở Số dư và mức sử dụng AI, chọn mô hình, nhập tin đã bỏ dữ liệu nhạy cảm rồi bấm Soạn phản hồi bằng hạn mức gói. Không tự gửi. Kiểm tra số đã dùng trên trang tài khoản. Khi mất kết nối, kiểm tra chi phí trước khi soạn lại. Mục này dùng được trong web mobile và cửa sổ tài khoản desktop dùng cùng trang. Các lựa chọn chat cũ vẫn dùng nguồn chi phí riêng. Không có nút mua gói ở đây. Cần kiểm tra trên bản đóng gói trước khi phát hành.

## Theo dõi nguồn tiền

Trong Quản lý thử nghiệm, bấm Kiểm tra ngân sách thử. Đọc trần toàn thời gian của đúng workspace và tình trạng số dư nếu có quyền. Trần này không phải số tiền còn lại. Giá trị toàn tài khoản có thể thay đổi do các sản phẩm khác. Không cấp thêm quyền chỉ để hiển thị số dư. Khi kết quả không xác định, kiểm tra trực tiếp Activity và Credits. Máy chủ yêu cầu xác nhận trần dương không quá 1 USD trước mỗi lượt suy luận thử. Không tự nạp tiền. Xem [OpenRouter OpenAPI](https://openrouter.ai/openapi.json).

Sau một phút, mỗi khoản giữ có mã generation được kiểm tra lại tối đa tám lần, giãn dần tới một giờ giữa các lần. Tác vụ chỉ đọc bằng chứng chi phí, không gửi lại nội dung. Khi không có mã, hết lần thử hoặc chi phí không khớp, kiểm tra theo mã yêu cầu, tài khoản và thời gian trong Chờ đối soát. Không tự giải phóng phần giữ hay cấp thêm hạn mức.

## Hết kỳ và đăng ký lại

Khi đã hủy tự gia hạn, khách vẫn dùng đến cuối kỳ đã trả nếu đăng ký còn hoạt động. Không cấp thêm ngày dùng AI khi thanh toán quá hạn. Khách có thể kiểm tra Portal, hóa đơn, dữ liệu và các kết nối riêng. Chỉ cho đăng ký lại khi Paddle xác nhận đã hủy và không còn kỳ đã trả hiện tại hoặc tương lai. Đơn mới áp dụng danh mục hiện hành và giữ lịch sử các kỳ trước. Khoản điều chỉnh đến muộn gắn với đúng thanh toán cũ. Không tính lại ưu đãi giới thiệu kỳ đầu.

Trước nâng cấp, dừng dịch vụ, kiểm tra và lưu bản xuất cùng sổ gốc. Khi chạy lần đầu, máy chủ chuyển bảng hợp đồng sang lưu cả hợp đồng cũ trong một giao dịch. Không chạy phiên bản cũ trên sổ đã có nhiều hợp đồng. Khi cần dừng tính năng, dừng checkout và giữ máy chủ xử lý thông báo trên phiên bản hiểu dữ liệu mới.

## Kiểm tra triển khai

Chạy `node deployment.mjs check-only` để đọc Paddle. Lệnh chỉ gửi GET, đối chiếu từng sản phẩm, giá và đích nhận thông báo. Xem [cấu hình thông báo Paddle](https://developer.paddle.com/api-reference/notification-settings/get-notification-setting/). Trong sandbox, chạy thêm `node check-staging.mjs`. Khi bật checkout và trước mỗi lần tạo đơn thử, hệ thống kiểm tra lại cấu hình. Lệnh tạm dừng luôn có hiệu lực nếu bấm trong lúc kiểm tra.

Đích phải đăng ký ít nhất các sự kiện sau.

- transaction.completed, transaction.payment_failed, transaction.past_due, transaction.updated
- subscription.created, subscription.updated, subscription.past_due, subscription.activated, subscription.paused, subscription.resumed, subscription.canceled
- adjustment.created, adjustment.updated

**Môi trường thật luôn đóng.** Chỉ sau khi có phê duyệt và ID sản phẩm thật, tạo cấu hình riêng theo mẫu trên ở kho production, với environment và PADDLE_ENVIRONMENT là live. Đặt clientToken là token công khai live, origin là miền HTTPS được duyệt, accounts là dịch vụ tài khoản thật, notification là ID đích live. Tách hoàn toàn khóa API chỉ đọc, bí mật webhook, tài khoản quản trị, workspace, chính sách, khóa mã hóa, thư mục authority và bản xuất khỏi sandbox. Chạy lệnh check-only trong môi trường riêng. Không chạy service.mjs với live. Không sử dụng danh sách khách thử trên production.

Kiểm tra này không xác nhận merchant, phê duyệt miền, liên kết token phía trình duyệt, khả năng giao webhook, quyền phân phối sản phẩm, chính sách thuế hay giao dịch thật. Cần kiểm tra từng mục trong dashboard và bằng thử nghiệm giao dịch có giới hạn được duyệt riêng. Không mở checkout công khai dựa trên kết quả lệnh.

## Xác minh Paddle Live trước khi thu tiền

Đăng nhập [Paddle Live](https://vendors.paddle.com/) bằng tài khoản của doanh nghiệp. Hoàn thành [xác minh của Paddle](https://developer.paddle.com/api-reference/verifications/) trong dashboard. Dùng môi trường riêng và khóa chỉ đọc. Không dùng biến môi trường, tệp hoặc sổ của sandbox. Không chuyển dịch vụ thử sang live. Kiểm tra theo [hướng dẫn chính thức](https://developer.paddle.com/build/go-live-checklist/).

1. Khi đã có PADDLE_ENVIRONMENT=live và PADDLE_API_KEY trong môi trường, chạy `node deployment.mjs check-merchant`. Cần quyền `verification.read`. Nếu nhận `merchant_action_required`, chủ tài khoản cần hoàn tất bước Paddle hiển thị. Khi không có bản ghi onboarding, cần kiểm tra thủ công, kể cả với tài khoản cũ.
2. Dùng AI_CONFIG riêng, gồm các trường cho Live tương ứng với mẫu trên, bỏ thông tin người thử sandbox. Đặt trang thanh toán mặc định đúng đường dẫn /checkout trên miền đã duyệt. Bổ sung quyền đọc checkout_domain, checkout_settings, client_token, sản phẩm, giá và cấu hình thông báo. Chạy `node deployment.mjs check-only initial` trước khi có sổ hoặc `node deployment.mjs check-only` khi có sổ Live đã dừng sạch. Kiểm tra cả ba giá tháng USD. Không dùng `initial` để thay cho sổ hiện hành.
3. Nếu nghiệm thu riêng 1 USD, dùng sản phẩm SaaS riêng được duyệt với custom_data.startupbot bằng `founder-acceptance`, giá tiêu chuẩn một lần, 100 cent USD đã gồm thuế, số lượng đúng 1, không dùng thử hay giá khu vực. Thêm `acceptance` cùng dạng product và price với ba gói trên. Giữ đủ ba cặp ID chính. Chạy `node deployment.mjs check-dollar`. Lệnh kiểm tra mức tối thiểu hiện tại từ [Paddle Currencies](https://developer.paddle.com/api-reference/currencies/list-currencies/), [miền](https://developer.paddle.com/api-reference/checkout-domains/), [liên kết mặc định](https://developer.paddle.com/api-reference/settings/get-checkout-url/), token và đích thông báo. Kết quả xác nhận cấu hình của mục 1 USD, không thay thế việc kiểm tra ba gói.

Các lệnh chỉ đọc, không tạo giao dịch, không bật bán và luôn trả commercialGo bằng false khi chạy thành công. Chưa xác nhận trang đã phục vụ Paddle.js Live hay webhook đã đến. Không trả tiền nếu tổng cuối khác 1 USD, có gia hạn hoặc không rõ sản phẩm. Không dùng kết quả kiểm tra này để cấp hạn mức. Cần kiểm tra riêng giao dịch, hóa đơn, thông báo đã ký và cấp quyền trên phiên bản được phép chạy thật.

Với đơn 1 USD đã được chuẩn bị và phê duyệt riêng, xem [nghiệm thu thanh toán và khôi phục webhook](PADDLE-ACCEPTANCE.md).

## Trợ lý công việc trên web

Chọn soạn phản hồi, tóm tắt ghi chú hoặc lập kế hoạch. Máy chủ tự đặt hướng dẫn cho từng công việc. Mỗi lượt chỉ nhận yêu cầu mới và tối đa một câu trả lời trước dưới dạng văn bản tham khảo. Tổng cộng tối đa 12.000 byte UTF-8. Không gửi danh sách tin nhắn, vai trò, công cụ hay khóa từ trình duyệt. Từng lượt có mã riêng, tính cả ngữ cảnh vào phần giữ trước khi gọi mô hình. Lịch sử hiển thị tối đa tám lượt trong bộ nhớ của thẻ. Chọn Việc mới để xóa và đổi công việc. Không nhập dữ liệu khách thật vào môi trường thử. Cửa sổ tài khoản trong ứng dụng và thiết bị di động vẫn chỉ soạn phản hồi một lượt.

## Khi mô hình biến mất

Máy chủ làm mới danh mục mỗi phút và dừng nhận yêu cầu mới sau 90 giây nếu không thể làm mới. Mỗi lần gửi đều kiểm tra trực tiếp giá, chính sách và endpoint của model đã chọn. Khi model ngừng phục vụ, người dùng cần tự chọn lại. Lệnh dưới đây chỉ đọc danh mục công khai.

```sh
node --input-type=module -e 'import {availableRoutes} from "./inference.mjs"; console.log(await availableRoutes())'
```

## Giá VND và kiểm thử payOS

- Trong Quản trị, mở **Giá payOS bằng đồng Việt Nam**, nhập số nguyên cho từng gói và xác nhận bảng giá. Ban đầu cả ba giá bằng 0, tức là tắt. Giới hạn cấu hình của ứng dụng cho giá khác 0 là 2.000 đến 999.999.999 đồng. Không tự quy đổi USD. Một kỳ trả trước dài một tháng theo giờ Việt Nam, không tự động gia hạn. Hạn mức AI vẫn lấy từ phiên bản danh mục khi đặt hàng.
- Thay đổi danh mục hoặc giá Paddle làm ngừng chào giá VND cũ cho đơn mới. Kiểm tra lại hạn mức, phí và biên lợi nhuận rồi lưu bảng VND mới. Muốn hoàn tác, nhập lại giá cũ thành phiên bản mới. Đơn đã phát hành giữ giá gốc. Đặt 0 không hủy đường dẫn đã gửi. Doanh số VND được tách khỏi doanh số USD. Chưa tính hoa hồng, thuế, quy đổi hay tự động hoàn tiền VND.
- [payOS dùng môi trường thật](https://payos.vn/docs/moi-truong-test/). Không dùng khóa trong trình duyệt, ứng dụng di động hay Git. Máy chủ Sandbox mặc định tắt payOS. PAYOS_MODE=verify-only chỉ xác minh thông báo tại /webhooks/payos và đọc lại giao dịch. Dịch vụ không phát hành đơn thật. Không trỏ kênh bán hàng vào máy thử. Chỉ dùng kênh kiểm thử riêng đã được chủ tài khoản cho phép.
- Cấu hình riêng PAYOS_CLIENT_ID, PAYOS_API_KEY và PAYOS_CHECKSUM_KEY. Kiểm tra kênh độc lập bằng node apps/ai-pilot/commercial/payos-check.mjs check với PAYOS_TEST_ORIGIN là origin HTTPS và PAYOS_TEST_STATE là đường dẫn tuyệt đối tới tệp mới trong thư mục riêng 0700 ngoài Git. Lệnh này chỉ kiểm tra cục bộ. Chỉ sau khi đã liên kết tài khoản đúng tên và được phép thử thật, chọn đúng một lệnh theo số tiền được duyệt. `create-test-1000` tạo yêu cầu 1.000 đồng, `create-test-2000` tạo yêu cầu 2.000 đồng. Các lệnh này không chuyển tiền hay cấp quyền. Chưa xác nhận mức tối thiểu của ngân hàng. Khi có lỗi, giữ tệp trạng thái, không tăng số tiền hoặc tạo lại yêu cầu. Chủ tài khoản tự kiểm tra người nhận và quyết định việc trả tiền. Dùng status để đọc kết quả. Không gửi nội dung tệp, thông tin ngân hàng hoặc khóa qua chat.
- Khi mất phản hồi không tạo lại đơn. Đối chiếu mã đơn, mã liên kết, giao dịch, số tiền và kênh trên trang quản trị payOS. Thiếu liên kết đã xác nhận, trả thiếu, trả thừa, nhiều giao dịch hoặc sai mã đều phải xử lý thủ công trước khi cấp quyền. Không dùng trang quay về làm bằng chứng thanh toán. Khi dừng tích hợp, tạm dừng checkout, giữ nguyên sổ và hoàn tất đối soát các đơn đang mở trước khi ngừng nhận webhook.

## Tiếp tục công việc trên thiết bị khác

Trang tài khoản và web di động hỗ trợ lưu tiến độ theo lựa chọn của người dùng ở bước đầu tiên. Mặc định tắt. Tối đa 20 việc đã lưu đồng thời cho mỗi tài khoản. Mỗi việc có hiệu lực tối đa 24 giờ từ lúc bắt đầu và không vượt quá thời điểm hết kỳ. Phải xác minh lại cùng tài khoản và kỳ trước khi mở hoặc chạy tiếp. Mở bản lưu chỉ đọc dữ liệu. Khi tiếp tục, bước mới vẫn chịu giới hạn chi phí của việc gốc.

Máy chủ lưu nội dung và kết quả dưới dạng mã hóa trong bảng riêng với ngữ cảnh tài khoản, kỳ và bước. Khi hết hạn, dịch vụ chặn truy cập ngay, dọn các bản ghi khi khởi động và định kỳ lúc đang chạy. Bản sao lưu cũ có thể còn dữ liệu mã hóa cho đến khi hết chu kỳ lưu trữ. Xóa bản lưu cũng chặn các bước tiếp theo nhưng không thu hồi văn bản đã hiện trên thiết bị khác, hủy yêu cầu đã gửi hay thay đổi lịch sử chi phí. Khi thiếu kết quả, kiểm tra khoản chờ trước khi tạo việc khác. Không phát lại bước chỉ vì mất phản hồi.

## Đối soát đơn đang chờ sau khi thu tiền

Paddle có thể báo [đã thu tiền](https://developer.paddle.com/webhooks/transactions/transaction-paid/) trước khi [hoàn tất xử lý](https://developer.paddle.com/webhooks/transactions/transaction-completed/). Khi đã lưu bằng chứng thu tiền hoặc hoàn tất từ thông báo có chữ ký hoặc lần đọc API, trang tài khoản ẩn thao tác tiếp tục và hủy đơn. Hệ thống chỉ cấp hạn mức sau khi đọc lại giao dịch đã hoàn tất và kiểm tra đúng khách, gói, giá và kỳ sử dụng.

Khi nâng cấp, hệ thống chuyển các thông báo thu tiền hoặc hoàn tất đã đánh dấu xử lý xong sang kiểm tra nếu đơn USD tương ứng vẫn đang chờ và chưa được cấp hạn mức. Không tự cấp hạn mức cho đơn cũ.

Với những đơn này hoặc nếu số liệu chưa khớp sau 16 lần đọc, mở **Thông báo Paddle cần xử lý** trong quản trị. Tìm sự kiện theo mã trong Paddle, kiểm tra giao dịch, thuê bao và mọi điều chỉnh. Khi đã giải quyết nguyên nhân, dùng **Đối soát lại với Paddle** và xác nhận đúng mã sự kiện. Thao tác chỉ xếp hàng cho một lần đọc tiếp theo, giữ số lần đã thử và ghi nhật ký. Cập nhật lại trang để xem kết quả. Nếu còn lỗi, đối chiếu thủ công trước khi thử tiếp. Gửi lại cùng mã sự kiện không tự mở lại một hồ sơ đã chuyển sang kiểm tra. Không yêu cầu khách trả tiền lần nữa.

## Hủy đơn Paddle chưa thanh toán

Đăng ký thêm [transaction.canceled](https://developer.paddle.com/webhooks/transactions/transaction-canceled/) cho đích thuê bao. Đích cũ không có sự kiện này có thể bỏ lỡ việc hủy từ bên ngoài. Để khách tự hủy, khóa máy chủ cần quyền đọc và cập nhật giao dịch. Không cấp quyền này cho trình duyệt. Kiểm tra riêng trong Sandbox trước khi dùng với khách.

Từ trang tài khoản, khách chọn **Hủy đơn chưa thanh toán** rồi xác nhận đúng gói. Đơn chưa gửi được đóng tại máy chủ. Với đơn đã gửi, chỉ yêu cầu [Paddle hủy](https://developer.paddle.com/api-reference/transactions/update-transaction/) giao dịch tự động ở trạng thái draft hoặc ready nếu chưa thu tiền. Đọc lại trạng thái trước khi giải phóng tiền dự phòng. Khách có thể chọn lại theo giá hiện hành sau khi máy chủ xác nhận đã hủy.

Mất phản hồi, chưa biết mã giao dịch sau khi gửi, thanh toán đang xử lý hoặc số liệu không khớp thì giữ khoản dự phòng. Đối chiếu với Paddle, kiểm tra nhật ký thông báo và gửi lại sự kiện đã xác minh nếu cần. Không xóa bản ghi hay tạo giao dịch thay thế để thử. Đóng cửa sổ thanh toán không hủy đơn. Nếu miền thanh toán không khớp, máy chủ giữ mã giao dịch để đối chiếu và chặn liên kết. Nếu Paddle đã thu tiền trên đơn bị chặn, giữ nguyên bằng chứng, kiểm tra hóa đơn và thuê bao trong Paddle, dừng yêu cầu trả lại lần hai và xử lý thủ công trước khi mở đơn khác. Đơn đã thu tiền dùng quy trình quản lý thuê bao và hoàn tiền riêng.

## Lần đăng ký đầu trong Sandbox

Giữ cấu hình `owners` nếu đã biết ba ID. Trên sổ thử riêng chưa dùng, có thể **thay** trường này bằng `"invitedEmails":["one@example.org","two@example.org","three@example.org"]` trong tệp cấu hình riêng. Dùng đúng ba địa chỉ thử được phép. Giữ nguyên `admin` là ID riêng đã xác minh. Không đưa tệp thật vào Git hoặc gửi qua chat.

Sau khi người dùng xác minh email, dịch vụ tài khoản tạo ID ở lần đầu. Máy chủ lưu mã băm địa chỉ và ràng buộc lời mời với ID trong cùng giao dịch tạo phiên. Không sử dụng email làm khóa tính phí. Đổi chủ địa chỉ không chuyển giao quyền. Danh sách đã lưu cần trùng khớp khi khởi động lại. Đăng ký không tự cấp gói. Mức chi và trạng thái tạm dừng vẫn áp dụng. Khi cần quay về cấu hình cũ, tạm dừng bán và suy luận, đối chiếu các ID đã gắn trong ai_invitations, giữ nguyên ID có quyền đã cấp rồi kiểm tra trước khi phục vụ lại. Không khôi phục bằng cách xóa bảng.

Chạy `node --test scripts/account-journey.test.mjs` từ thư mục này sau khi cài phụ thuộc workspace. Bài thử chạy cả luồng đăng nhập cũ và dịch vụ tài khoản riêng với Better Auth, mật khẩu và các migration D1 trên máy. Với từng gói Plus, Super và Ultra, trình duyệt thử duyệt hai phiên ứng dụng riêng. Bài thử kiểm tra mã giá và số lượng của đơn, cùng kỳ thanh toán, lịch sử trò chuyện tiếp nối, hạn mức sau mỗi lượt và đăng xuất từng phiên. Hộp thư tạm chỉ tồn tại trong bộ nhớ. Không gửi email ra ngoài, không gọi dịch vụ thu tiền hoặc AI thật.

## Thử nhóm song song trên máy đủ tài nguyên

Mặc định vẫn chỉ một lượt. Trong danh mục thử riêng, quản trị viên có thể chọn tối đa năm lượt cho **phiên bản Ultra mới**. Giữ nguyên giá, ngân sách và hạn mức các gói cũ. Khách muốn thử cần chọn nhóm phân tích, chọn chạy đồng thời và tự nhập trần tác vụ từ 0,10 USD. Không tự tăng trần. Mỗi vai trò nhận cùng nội dung đã duyệt, chỉ phân tích văn bản. Chưa có quyền điều khiển máy hoặc liên hệ khách hàng.

Máy chủ phải đủ năm chỗ xử lý đồng thời. Dịch vụ dành trước chỗ xử lý cho cả nhóm rồi kiểm tra quyền và giữ ngân sách riêng từng lượt. Khi có kết quả, đợi xác nhận chi phí trước bước tổng hợp. Dừng hoặc gián đoạn có thể phát sinh chi phí cho các lượt đã gửi. Hãy kiểm tra lịch sử tác vụ trước khi tạo việc mới. Nhóm song song không lưu nội dung để chuyển thiết bị. Nếu cần mở lại công việc, chọn nhóm tuần tự và bật lưu từ đầu.

Giữ cấu hình một lượt cho khách thử hiện có. Nếu cần ngừng thử, tạm dừng suy luận cho tài khoản, chờ đối soát và đưa cấu hình gói mới về một lượt. Không xóa bảng tác vụ hoặc hạ phiên bản khi còn hợp đồng cần năm lượt.

## Đối chiếu Excel trên trang tài khoản

Trong **Làm việc với AI**, chọn **Đối chiếu hai cột Excel**. Dùng bảng .xlsx tối đa 2 MB. Trên trang tính đầu, chọn hai cột cùng đơn vị, tiêu đề bằng chữ và tối đa 500 dòng số nguyên hiển thị. Kiểm tra thứ tự trước khi chọn tệp. Công cụ so sánh theo dòng, không ghép mã hoặc tự đổi đơn vị. Dùng giá trị nguyên lưu trong ô. Không dùng công thức, ô ngày hoặc số thập phân.

Tải bảng tổng hợp và các dòng lệch trước khi đổi việc. Bảng chi tiết có số dòng gốc, hai giá trị và hiệu cột sau trừ cột trước. Hai sai lệch ngược dấu có thể bù nhau nên cần xem cả tổng độ lệch tuyệt đối. Tạo và tải báo cáo chạy ở trình duyệt, không gọi mô hình.

Nếu muốn hỏi AI, đọc phần tổng hợp và đánh dấu đồng ý trước khi gửi câu hỏi. Mỗi lượt gửi dùng ngân sách của cùng cuộc trò chuyện. Khi chọn lưu tiến độ, phần tổng hợp gửi đi, câu hỏi và câu trả lời thuộc nội dung trò chuyện. Mở lại trên thiết bị khác sẽ không có tệp gốc hoặc liên kết tải. Muốn kiểm tra chi tiết, dùng bản đã tải hoặc chọn lại tệp trong việc mới.

Trong **AI chọn cách phân tích hai cột Excel**, lượt trả phí đầu tiên chỉ gửi câu hỏi. Mô hình chọn phân tích tăng giảm hoặc mức tập trung của các dòng lệch. Trình duyệt tính trên hai cột đã chọn. Kiểm tra phần số liệu đề xuất và chỉ đồng ý nếu được phép chia sẻ, nhất là khi có ít dòng. Lượt viết báo cáo gửi câu hỏi ban đầu và các chỉ số đã xem, dùng chung ngân sách với lượt chọn cách tính. Dừng trước lượt này vẫn tính phí lượt đã gửi. Nếu mô hình không trả về đúng một phép tính hợp lệ, xem lại chi phí trước khi tạo việc mới. Chế độ này không lưu tiến độ trên máy chủ. Hãy tải tệp chi tiết và lưu báo cáo trước khi rời trang.

Kiểm tra bằng Chrome từ thư mục gốc của kho mã. Lệnh sau dùng hồ sơ tạm, dịch vụ tài khoản cục bộ, dữ liệu mẫu và mô hình giả lập.

```sh
OMB_CDP_E2E=1 pnpm exec vitest run scripts/testing/commercial-excel.e2e.test.mjs
```
