# Đóng gói StartupBot cho khách hàng

Giữ checkout sạch ở SHA nguồn đã duyệt. Cập nhật `origin/main` trước khi ký và sau khi phê duyệt kết quả, giữ nguyên SHA nguồn khi chạy lại. [Hồ sơ phê duyệt](../../compliance/README.md#desktop-review) tách theo hệ điều hành, kiến trúc và từng tệp. Mục `sign` cho phép tạo ứng viên đã ký. Chỉ chạy `accept` khi từng định dạng đã có biên nhận cho chính tệp đó. Các lệnh này không tự công bố bản tải.

## Mac Apple Silicon và Intel

Trên máy Mac đúng kiến trúc arm64 hoặc x64 dùng để phát hành, cài Node.js 24 trở lên, pnpm theo package.json và Xcode Command Line Tools. Đăng nhập Apple Developer và cài chứng thư **Developer ID Application** cùng khóa riêng vào Keychain. Dùng notarytool lưu thông tin xác thực vào profile Keychain tên startupbot-notary hoặc đặt STARTUPBOT_NOTARY_PROFILE thành tên profile sẵn có. Apple hướng dẫn thiết lập tại [Developer ID](https://developer.apple.com/developer-id/).

Dùng Node cùng kiến trúc máy. Chạy hai lệnh sau từ checkout của phiên bản đã duyệt.

```bash
scripts/customer-mac.sh preflight
scripts/customer-mac.sh build
```

Nếu Keychain có nhiều chứng thư hợp lệ, đặt STARTUPBOT_SIGNING_SHA1 thành fingerprint của chứng thư được chọn. Lệnh build dựng app, ký app và DMG, yêu cầu Apple notarize, ghim vé vào DMG, kiểm tra Gatekeeper, cài vào thư mục biệt lập và mở bản đã cài. Giữ nguyên cả thư mục đầu ra. Đối chiếu tệp `.review.json` và `.cdx.json` cho DMG và ZIP cập nhật. Sau khi cả hai định dạng được duyệt, chạy lệnh đầu tiên với thư mục đó và Team ID của nhà phát hành. Lệnh thứ hai chỉ kiểm lại DMG.

```bash
scripts/customer-mac.sh accept /path/to/signed-output TEAM_ID
scripts/customer-mac.sh verify /path/to/StartupBot.dmg TEAM_ID
```

Lệnh `accept` kiểm lại gói đã ký và tạo thư mục `customer` có DMG, checksum và hướng dẫn. Giữ ZIP cùng manifest đúng kiến trúc cho kênh cập nhật.

## Windows x64 và arm64

Trên máy ký Windows có chứng thư code signing và khóa riêng trong Windows Certificate Store, chạy PowerShell từ repo. Thay THUMBPRINT bằng 40 ký tự hex của chứng thư đã chọn.

```powershell
.\scripts\customer-windows.ps1 preflight -Thumbprint THUMBPRINT
.\scripts\customer-windows.ps1 build -Thumbprint THUMBPRINT
.\scripts\customer-windows.ps1 verify -Thumbprint THUMBPRINT -Installer C:\path\to\StartupBot-setup.exe
```

Lệnh build kiểm tra chữ ký Authenticode, dấu thời gian và thumbprint trên EXE cài đặt và ứng dụng đã đóng gói. Chuyển EXE sang máy thử Windows sạch có Node.js cùng kiến trúc, checkout cùng commit và dependencies. Chạy `inspect` để cài thử, kiểm chữ ký, mở bằng hồ sơ riêng và thu `windows.review.json` cùng `windows.cdx.json`. Sau khi đã duyệt EXE, dùng `accept` trên máy thử sạch với chính bộ cài đó. Chỉ bước này tạo thư mục giao khách.

```powershell
.\scripts\customer-windows.ps1 inspect -Thumbprint THUMBPRINT -Installer C:\path\to\StartupBot-setup.exe
.\scripts\customer-windows.ps1 accept -Thumbprint THUMBPRINT -Installer C:\path\to\StartupBot-setup.exe
```

Bản mới có chữ ký hợp lệ vẫn có thể gặp cảnh báo danh tiếng SmartScreen trên một số máy.
