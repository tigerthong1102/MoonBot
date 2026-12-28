package com.openmausbot.companion.core

import kotlinx.serialization.Serializable

@Serializable
data class DeviceSource(val scope: String, val name: String, val kind: String, val text: String) {
    companion object {
        const val FORMAT = "startupbot-memory-v1"
        const val MAX_BYTES = 524288
        const val LOCAL_ALLOWANCE = 2_000_000_000L
    }
}

// Keep desktop commands out of local lookup and the message body, before server routing.
// Patterns mirror apps/ai-pilot/mobile-desktop-task.mjs and are checked by its tests.
internal object ChatMemory {
    private val polite = Regex("""^(?:(?:hãy|vui lòng|làm ơn|nhờ(?: bạn)?|giúp tôi|please|can you|could you)\s+)+""", RegexOption.IGNORE_CASE)
    private val startApp = Regex("""^(?:mở|chạy|khởi động|open|launch|start|run)\s+(?:(?:phần mềm|ứng dụng|ứng dụng kế toán|microsoft|the)\s+)*(?:misa|excel|quickbooks|word|powerpoint|outlook|finder|file explorer|notepad|photoshop|autocad|visual studio code)(?=$|[\s.,!?:])""", RegexOption.IGNORE_CASE)
    private val explicitApp = Regex("""^(?:mở|chạy|khởi động|open|start|launch|run)\s+(?:(?:the|desktop)\s+)?(?:ứng dụng|phần mềm|app(?:lication)?|program)\s+\S""", RegexOption.IGNORE_CASE)
    private val localFile = Regex("""(?:^|\s)(?:[a-z]:[\\/]|~?\/(?:Users|home|Documents|Downloads|Desktop)\/)|(?:tệp|tập tin|thư mục|file|folder) .+\.(?:xlsx?|docx?|pptx?|pdf|csv)(?=$|[\s?!,])""", RegexOption.IGNORE_CASE)
    private val localAction = Regex("""^(?:mở|chạy|cập nhật|chỉnh sửa|sửa|lưu|đối chiếu|nhập|xuất|ghi|xóa|kiểm tra|open|run|edit|update|save|reconcile|enter|import|export|delete|check)\s""", RegexOption.IGNORE_CASE)
    private val localTarget = Regex("""(?:\b(?:misa|quickbooks)\b|(?:trên|trong|vào|từ) (?:phần mềm )?(?:misa|excel)|(?:in|into|from|using) (?:microsoft )?excel\b|(?:trên|từ) (?:máy tính|desktop|ổ đĩa)\b|(?:on|from) (?:my|the) (?:computer|desktop|local drive)\b)""", RegexOption.IGNORE_CASE)
    private val desktopControl = Regex("""^(?:take (?:a )?screenshot of (?:my|the) (?:computer|desktop|laptop|mac|pc)\b|(?:click|type|scroll) .{0,100} (?:on my screen|in my browser)\b|chụp (?:ảnh )?màn hình (?:máy tính|laptop)|(?:run|execute) .{0,100} in (?:my )?(?:terminal|powershell)\b)""", RegexOption.IGNORE_CASE)
    private val launchTool = Regex("""^(?:mở|chạy|khởi động|open|launch|start|run)\s+(?:google chrome|firefox|safari|terminal|powershell)(?=$|[\s.,!?:])""", RegexOption.IGNORE_CASE)
    private val fileOperation = Regex("""^(?:find|move|rename|copy|print|install|uninstall|tìm|di chuyển|đổi tên|sao chép|in|cài đặt|gỡ cài đặt)\s""", RegexOption.IGNORE_CASE)
    private val machine = Regex("""(?:(?:on|from|in|to) (?:my|the) (?:computer|desktop|laptop|pc|mac|local drive|downloads folder|documents folder|cloud pc|cloud desktop)\b|(?:trên|từ|trong|vào) (?:laptop|thư mục downloads|máy ảo|máy tính))""", RegexOption.IGNORE_CASE)
    private val web = Regex("""(?:^(?:tìm|tìm kiếm|tra cứu|search|search the web|web search|look it up|browse the web)[\s.!?]*$)|(?:^(?:(?:hãy|thử|giúp tôi|bạn)\s+)*(?:tìm(?: kiếm)?|tra(?: cứu)?|kiểm tra)\s+(?:(?:giúp (?:tôi|mình)|thông tin)\s+)?(?:trên\s+)?(?:mạng|web|internet|google)(?:[\s,:.!?]|$))|(?:^(?:please\s+)?(?:search (?:the )?(?:web|internet|online)|web search|look (?:this |it )?up online|browse the web)(?:[\s,:.!?]|$))""", RegexOption.IGNORE_CASE)
    private val would = Regex("""^would you\s+""", RegexOption.IGNORE_CASE)
    private val wordCount = Regex("""^run (?:a )?word count\b""", RegexOption.IGNORE_CASE)

    fun allowed(prompt: String): Boolean {
        val text = java.text.Normalizer.normalize(prompt.trim(), java.text.Normalizer.Form.NFC)
        if (text.startsWith("/") || web.containsMatchIn(text)) return false
        val request = text.replaceFirst(polite,"")
        if (wordCount.containsMatchIn(request)) return true
        val task = request.replaceFirst(would,"").replaceFirst(polite,"")
        if (startApp.containsMatchIn(task) || explicitApp.containsMatchIn(task) ||
            desktopControl.containsMatchIn(task) || launchTool.containsMatchIn(task)) return false
        if (localAction.containsMatchIn(task) && localTarget.containsMatchIn(task)) return false
        return !((localAction.containsMatchIn(task) || fileOperation.containsMatchIn(task)) &&
            (machine.containsMatchIn(task) || localFile.containsMatchIn(task)))
    }
}
