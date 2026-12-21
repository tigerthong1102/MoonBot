const polite = /^(?:(?:hãy|vui lòng|làm ơn|nhờ(?: bạn)?|giúp tôi|please|can you|could you)\s+)+/iu;
const startApp =
  /^(?:mở|chạy|khởi động|open|launch|start|run)\s+(?:(?:phần mềm|ứng dụng|ứng dụng kế toán|microsoft|the)\s+)*(?:misa|excel|quickbooks|word|powerpoint|outlook|finder|file explorer|notepad|photoshop|autocad|visual studio code)(?=$|[\s.,!?:])/iu;
const explicitApp = /^(?:mở|chạy|khởi động|open|start|launch|run)\s+(?:(?:the|desktop)\s+)?(?:ứng dụng|phần mềm|app(?:lication)?|program)\s+\S/iu;
const localFile = /(?:^|\s)(?:[a-z]:[\\/]|~?\/(?:Users|home|Documents|Downloads|Desktop)\/)|(?:tệp|tập tin|thư mục|file|folder) .+\.(?:xlsx?|docx?|pptx?|pdf|csv)(?=$|[\s?!,])/iu;
const localAction =
  /^(?:mở|chạy|cập nhật|chỉnh sửa|sửa|lưu|đối chiếu|nhập|xuất|ghi|xóa|kiểm tra|open|run|edit|update|save|reconcile|enter|import|export|delete|check)\s/iu;
const localTarget =
  /(?:\b(?:misa|quickbooks)\b|(?:trên|trong|vào|từ) (?:phần mềm )?(?:misa|excel)|(?:in|into|from|using) (?:microsoft )?excel\b|(?:trên|từ) (?:máy tính|desktop|ổ đĩa)\b|(?:on|from) (?:my|the) (?:computer|desktop|local drive)\b)/iu;
const desktopControl = /^(?:take (?:a )?screenshot of (?:my|the) (?:computer|desktop|laptop|mac|pc)\b|(?:click|type|scroll) .{0,100} (?:on my screen|in my browser)\b|chụp (?:ảnh )?màn hình (?:máy tính|laptop)|(?:run|execute) .{0,100} in (?:my )?(?:terminal|powershell)\b)/iu;
const launchTool = /^(?:mở|chạy|khởi động|open|launch|start|run)\s+(?:google chrome|firefox|safari|terminal|powershell)(?=$|[\s.,!?:])/iu;
const fileOperation = /^(?:find|move|rename|copy|print|install|uninstall|tìm|di chuyển|đổi tên|sao chép|in|cài đặt|gỡ cài đặt)\s/iu;
const machine = /(?:(?:on|from|in|to) (?:my|the) (?:computer|desktop|laptop|pc|mac|local drive|downloads folder|documents folder|cloud pc|cloud desktop)\b|(?:trên|từ|trong|vào) (?:laptop|thư mục downloads|máy ảo|máy tính))/iu;

export function needsDesktop(prompt, runtime, accountChat = true) {
  if (runtime === "desktop") return true;
  const text = prompt.trim().normalize("NFC").replace(polite, "");
  if (/^run (?:a )?word count\b/iu.test(text)) return false;
  const appOperation = value => startApp.test(value) || explicitApp.test(value) ||
    (localAction.test(value) && (localTarget.test(value) || localFile.test(value)));
  if (appOperation(text)) return true;
  if (!accountChat) return false;
  const task = text.replace(/^would you\s+/iu, "").replace(polite, "");
  return (task !== text && appOperation(task)) || desktopControl.test(task) || launchTool.test(task) ||
    ((localAction.test(task) || fileOperation.test(task)) && (machine.test(task) || localFile.test(task)));
}
