import Foundation
import SQLite3
import CryptoKit

public struct DeviceSource: Codable, Sendable, Hashable {
    public let format, scope, name, kind, text: String
    public init(scope: String, name: String, kind: String, text: String) {
        self.format = "startupbot-memory-v1"
        self.scope = scope
        self.name = name
        self.kind = kind
        self.text = text
    }
    public var wire: [String: String] { ["scope":scope, "name":name, "kind":kind, "text":text] }
}

public struct DeviceSourceInfo: Identifiable, Sendable {
    public let id: Int64
    public let name, kind, scope: String
    public let bytes: Int
}

public struct DeviceSourceBundle: Codable, Sendable {
    public static let version = "startupbot-memory-bundle-v1"
    public static let maxCount = 128
    public static let maxExportText = 1024 * 1024
    public let format, scope: String
    public let sources: [DeviceSource]

    public init(scope: String, sources: [DeviceSource]) {
        self.format = Self.version
        self.scope = scope
        self.sources = sources
    }

    public func encoded() throws -> Data {
        guard (1...Self.maxCount).contains(sources.count), sources.allSatisfy({ $0.scope == scope }),
              sources.reduce(0, { $0 + $1.text.utf8.count }) <= PhoneTwinDocument.maxFile else {
            throw DeviceMemoryError.invalid
        }
        let data = try JSONEncoder().encode(self)
        guard data.count <= PhoneTwinDocument.maxFile else { throw DeviceMemoryError.full }
        return data
    }
}

public enum DeviceMemoryError: Error { case invalid, full, duplicate, storage }

extension PhoneTwinChat {
    public static let localAllowance = 2_000_000_000
    public static let maxSource = 524288
    // Keep original passages and exports intact. Index extra terms only where unicode61
    // misses Vietnamese diacritics or words inside unspaced Japanese/Chinese text.
    private static func lookupTerms(_ text: String) -> [String] {
        let normalized = text.decomposedStringWithCompatibilityMapping.lowercased()
            .replacingOccurrences(of: #"\p{M}"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: "đ", with: "d")
        var terms = normalized.split { !$0.isLetter && !$0.isNumber }
            .filter { $0.count > 1 }.map { String($0.prefix(48)) }
        var previous: Unicode.Scalar?
        for scalar in normalized.unicodeScalars {
            if (0x3040...0x30ff).contains(scalar.value) || (0x3400...0x9fff).contains(scalar.value) {
                if let previous { terms.append(String(previous)+String(scalar)) }
                previous = scalar
            } else { previous = nil }
        }
        var seen = Set<String>()
        return terms.filter { seen.insert($0).inserted }
    }

    static let memoryTables = [
        "CREATE TABLE IF NOT EXISTS device_sources(id INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT,name TEXT,kind TEXT,size INTEGER,hash TEXT,UNIQUE(scope,kind,hash))",
        "CREATE TABLE IF NOT EXISTS device_parts(id INTEGER PRIMARY KEY,source INTEGER,part INTEGER,UNIQUE(source,part))",
        "CREATE VIRTUAL TABLE IF NOT EXISTS device_text USING fts4(body,tokenize=unicode61)",
        "CREATE VIRTUAL TABLE IF NOT EXISTS device_terms USING fts4(terms,tokenize=unicode61)",
        """
        CREATE TRIGGER IF NOT EXISTS drop_device_terms BEFORE DELETE ON device_parts BEGIN
          DELETE FROM device_terms WHERE docid=OLD.id;
        END
        """,
        """
        CREATE TRIGGER IF NOT EXISTS drop_device_parts BEFORE DELETE ON device_sources BEGIN
          DELETE FROM device_text WHERE docid IN (SELECT id FROM device_parts WHERE source=OLD.id);
          DELETE FROM device_parts WHERE source=OLD.id;
        END
        """
    ]

    public func deviceUsage() throws -> Int {
        try statement("SELECT coalesce(sum(size),0) FROM device_sources") {
            guard try step($0) else { throw DeviceMemoryError.storage }
            return Int(sqlite3_column_int64($0,0))
        }
    }

    public func deviceSources(_ scope: String, limit: Int = 20) throws -> [DeviceSourceInfo] {
        try statement("SELECT id,name,kind,size FROM device_sources WHERE scope=? ORDER BY id DESC LIMIT ?") { q in
            try bind(scope,to:q,at:1)
            sqlite3_bind_int64(q,2,Int64(limit))
            var rows = [DeviceSourceInfo]()
            while try step(q) {
                rows.append(DeviceSourceInfo(id:sqlite3_column_int64(q,0), name:text(q,1) ?? "",
                    kind:text(q,2) ?? "", scope:scope, bytes:Int(sqlite3_column_int64(q,3))))
            }
            return rows
        }
    }

    // Jobs keep their own SQLite connection. No UI-owned connection crosses actors.
    public func transferWorker() throws -> DeviceMemoryWorker {
        guard let file = sqlite3_db_filename(db,"main"), file.pointee != 0 else { throw DeviceMemoryError.storage }
        return DeviceMemoryWorker(path:String(cString:file))
    }

    public func deviceBundle(scope: String) throws -> DeviceSourceBundle {
        let items = try deviceSources(scope,limit:DeviceSourceBundle.maxCount + 1)
        guard (1...DeviceSourceBundle.maxCount).contains(items.count),
              items.reduce(0, { $0 + $1.bytes }) <= PhoneTwinDocument.maxFile else { throw DeviceMemoryError.full }
        return DeviceSourceBundle(scope:scope,sources:try items.reversed().map { try deviceSource($0) })
    }

    public func saveDeviceSource(_ input: DeviceSource, scope: String) throws {
        try writeDeviceSources([input],scope:scope,merging:false)
    }

    public func mergeDeviceBundle(_ bundle: DeviceSourceBundle, scope: String) throws {
        guard bundle.format == DeviceSourceBundle.version, bundle.scope == scope,
              (1...DeviceSourceBundle.maxCount).contains(bundle.sources.count),
              bundle.sources.reduce(0, { $0 + $1.text.utf8.count }) <= PhoneTwinDocument.maxFile else {
            throw DeviceMemoryError.invalid
        }
        try writeDeviceSources(bundle.sources,scope:scope,merging:true)
    }

    private func writeDeviceSources(_ sources: [DeviceSource], scope: String, merging: Bool) throws {
        guard sqlite3_exec(db,"BEGIN IMMEDIATE",nil,nil,nil) == SQLITE_OK else { throw DeviceMemoryError.storage }
        do {
            for source in sources {
                try Task.checkCancellation()
                try insertDeviceSource(source,scope:scope,merging:merging)
            }
            try Task.checkCancellation()
            guard sqlite3_exec(db,"COMMIT",nil,nil,nil) == SQLITE_OK else { throw DeviceMemoryError.storage }
        } catch { sqlite3_exec(db,"ROLLBACK",nil,nil,nil); throw error }
    }

    private func insertDeviceSource(_ input: DeviceSource, scope: String, merging: Bool) throws {
        guard input.format == "startupbot-memory-v1", input.scope == scope,
              ["twin","personal","ken"].contains(scope), ["skill","document","text"].contains(input.kind),
              !input.name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty, input.name.utf16.count <= 180,
              !input.name.unicodeScalars.contains(where: {
                  $0.properties.generalCategory == .control || $0 == "/" || $0 == "\\" ||
                  (0x202a...0x202e).contains($0.value) || (0x2066...0x2069).contains($0.value)
              }),
              !input.text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty, !input.text.unicodeScalars.contains(where: {
                  $0.properties.generalCategory == .control && ![9,10,12,13].contains($0.value)
              }),
              input.text.utf8.count <= Self.maxSource else { throw DeviceMemoryError.invalid }
        if scope == "twin", try profile().paused { throw DeviceMemoryError.invalid }
        if PhoneTwinSensitive.blocks(input.name) || PhoneTwinSensitive.blocks(input.text) { throw PhoneTwinContentError.sensitive }
        let hash = Data(SHA256.hash(data:Data(input.text.utf8))).base64EncodedString()
        try statement("INSERT OR IGNORE INTO device_sources(scope,name,kind,size,hash) VALUES(?,?,?,?,?)") { q in
            try bind(scope,to:q,at:1)
            try bind(input.name,to:q,at:2)
            try bind(input.kind,to:q,at:3)
            sqlite3_bind_int64(q,4,Int64(input.text.utf8.count))
            try bind(hash,to:q,at:5)
            _ = try step(q)

        }
        if sqlite3_changes(db) == 0 {
            if merging { return }
            throw DeviceMemoryError.duplicate
        }
        guard try deviceUsage() <= Self.localAllowance else { throw DeviceMemoryError.full }
        let source = sqlite3_last_insert_rowid(db)
        var part: Int64 = 0
        var chunk = ""
        func append() throws {
            try Task.checkCancellation()
            try statement("INSERT INTO device_parts(source,part) VALUES(?,?)") { q in
                sqlite3_bind_int64(q,1,source)
                sqlite3_bind_int64(q,2,part)
                _ = try step(q)
            }
            let row = sqlite3_last_insert_rowid(db)
            try statement("INSERT INTO device_text(docid,body) VALUES(?,?)") { q in
                sqlite3_bind_int64(q,1,row)
                try bind(chunk,to:q,at:2)
                _ = try step(q)
            }
            if chunk.utf8.contains(where: { $0 >= 128 }) {
                try statement("INSERT INTO device_terms(docid,terms) VALUES(?,?)") { q in
                    sqlite3_bind_int64(q,1,row)
                    try bind(Self.lookupTerms(chunk).joined(separator:" "),to:q,at:2)
                    _ = try step(q)
                }
            }
            part += 1
            chunk = ""
        }
        for scalar in input.text.unicodeScalars {
            if chunk.utf8.count+scalar.utf8.count>1200 { try append() }
            chunk.unicodeScalars.append(scalar)
            if scalar.properties.isWhitespace && chunk.utf8.count>960 { try append() }
        }
        if !chunk.isEmpty { try append() }
    }

    public func deviceSource(_ item: DeviceSourceInfo) throws -> DeviceSource {
        try statement("SELECT t.body FROM device_parts p JOIN device_text t ON t.docid=p.id WHERE p.source=? ORDER BY p.part") { q in
            sqlite3_bind_int64(q,1,item.id)
            var body = ""
            while try step(q) { body += text(q,0) ?? "" }
            guard !body.isEmpty, body.utf8.count==item.bytes else { throw DeviceMemoryError.invalid }
            return DeviceSource(scope:item.scope,name:item.name,kind:item.kind,text:body)
        }
    }

    public func forgetDeviceSource(_ item: DeviceSourceInfo) throws {
        try statement("DELETE FROM device_sources WHERE id=? AND scope=?") { q in
            sqlite3_bind_int64(q,1,item.id)
            try bind(item.scope,to:q,at:2)
            _ = try step(q)
        }
    }

    private static let fillerTerms = Set("the an it my our your its me we this that these those is are of for in to at on do does how can could would what when where which who why with and please la cua cho toi xin hoi thi nhu nao co khong".components(separatedBy:" "))
    private static let priceTerms: Set<String> = ["price","pricing","cost","costs","plan","package","much","gia","goi","bao","nhieu"]

    private enum Period { case month, year }
    private static func period(_ text: String) -> (unit:Period, phrase:String)? {
        let value = text.precomposedStringWithCompatibilityMapping.lowercased().replacingOccurrences(of:"_",with:" ")
        let monthly = value.range(of: #"(?:\bmonthly|\b(?:per|a|each)\s+month(?!\s+ago\b)|/\s*(?:mo|month|tháng)|\b(?:mỗi|hàng|hằng|theo)\s+tháng|\b(?:một|1)\s+tháng(?!\s+(?:[0-9]|trước|sau|qua|nữa)))\b"#, options:.regularExpression)
        let annual = value.range(of: #"(?:\b(?:annual(?:ly)?|yearly)|\b(?:per|a|each)\s+(?:year|annum)(?!\s+ago\b)|/\s*(?:yr|year|năm)|\b(?:mỗi|hàng|hằng|theo)\s+năm|\b(?:một|1)\s+năm(?!\s+(?:[0-9]|trước|sau|qua|nữa)))\b"#, options:.regularExpression)
        if let monthly, annual == nil { return (.month,String(value[monthly])) }
        if let annual, monthly == nil { return (.year,String(value[annual])) }
        return nil
    }

    private static let seats = try? NSRegularExpression(pattern:#"(?:^|[^\p{L}\p{N}.,+–—-])([0-9]{1,7})[\s-]+(?:users?|seats?|người(?:\s+dùng)?)(?![\p{L}\p{N}])"#)
    private static func seatCounts(_ text:String) -> Set<String> {
        let value = text.precomposedStringWithCanonicalMapping.lowercased().replacingOccurrences(
            of:#"(?:\b(?:up to|at least|at most|to|through|tối đa|tối thiểu|đến)|[0-9]\s*[-–—])\s+[0-9]+"#, with:" ", options:.regularExpression) as NSString
        let matches = seats?.matches(in:value as String, range:NSRange(location:0,length:value.length)) ?? []
        return Set(matches.map { value.substring(with:$0.range(at:1)) })
    }

    private static func queryTerms(_ query: String) -> [String] {
        let tokens = query.decomposedStringWithCompatibilityMapping.lowercased()
            .replacingOccurrences(of: #"\p{M}"#, with:"", options:.regularExpression)
            .split { !$0.isLetter && !$0.isNumber }
        let labels = zip(tokens,tokens.dropFirst()).compactMap { prefix, value -> String? in
            guard ["goi","plan","tier","model","series","sku"].contains(String(prefix)),
                  (value.count == 1 && value.first?.isASCII == true) || value.allSatisfy({ $0.isNumber }) else { return nil }
            return String(prefix)+" "+String(value)
        }
        let terms = lookupTerms(query)
        let topics = terms.count > 1 ? terms.filter { !fillerTerms.contains($0) } : terms
        let names = topics.filter { !priceTerms.contains($0) }
        if !labels.isEmpty {
            let parts = Set(labels.flatMap { $0.components(separatedBy:" ") })
            return labels + names.filter { !parts.contains($0) }
        }
        return !names.isEmpty && !Set(topics).isDisjoint(with: ["price","cost","gia","nhieu","much"]) ? names : topics
    }

    public func references(for question: String, scope: String, drafting: Bool = false) throws -> [DeviceSource] {
        var knownLesson = false
        if scope == "twin" {
            if try profile().paused { return [] }
            // A withheld or ambiguous lesson must not fall through to an older document.
            knownLesson = try statement("SELECT 1 FROM chat WHERE lesson_key=?1 UNION ALL SELECT 1 FROM import_lessons WHERE lesson_key=?1 LIMIT 1") { q in
                try bind(Self.lessonKey(question),to:q,at:1)
                return try step(q)
            }
        }
        if knownLesson { return [] }
        let search = String(question.prefix(2048)).replacingOccurrences(of:#"\b(?:[Pp]lan|[Mm]odel)\s+an?(?!\s+(?:costs?|pric(?:e|ing)|fees?|in|for|from|of|on|at|with|per|usd|eur|vnd|(?:monthly|annual(?:ly)?|yearly|renewal)(?=\s+(?:costs?|pric(?:e|ing)|fees?|rates?|charges?|(?:with(?:out)?|before|after|incl(?:uding)?|plus|in|per|for)\s+(?:[A-Z]{3}|usd|eur|vnd|gbp|vat|gst|\d+|tax(?:es)?|fees?|discounts?|seats?|users?))\b|\s*(?:[?.!,]|$)))\b)(?=\s+\p{L})"#,with:" ",options:.regularExpression)
        let terms = Self.queryTerms(search)
        let period = Self.period(search)
        let rateWords = period.map { Self.lookupTerms($0.phrase) } ?? []
        let topic = Set(terms.prefix(12)).subtracting(rateWords)
        let labels = terms.prefix(12).filter { $0.contains(" ") }
        let seats = labels.isEmpty ? [] : Self.seatCounts(search)
        let currency = Set(search.split { !$0.isLetter }.filter {
            !labels.isEmpty && $0.count == 3 && Locale.commonISOCurrencyCodes.contains(String($0))
        }.map { $0.lowercased() })
        let words = terms.prefix(12).sorted { $0.count > $1.count }
            .map { "\"" + $0 + "\"" }
        let query = "SELECT s.scope,s.name,s.kind,t.body,t.docid FROM device_sources s JOIN device_parts p ON s.id=p.source JOIN device_text t ON p.id=t.docid WHERE s.scope IN (?,?) AND "
        var found = [DeviceSource]()
        var scores = [DeviceSource:Set<String>]()
        var recency = [DeviceSource:Int64]()
        func collect(_ condition: String, _ match: String? = nil, ranked: Bool = false) throws {
            try statement(query+condition) { q in
                try bind(scope,to:q,at:1)
                try bind(scope=="ken" ? "personal" : scope,to:q,at:2)
                if let match { try bind(match,to:q,at:3) }
                var seen = Set<DeviceSource>()
                while found.count<4, try step(q) {
                    let row=DeviceSource(scope:text(q,0) ?? "",name:text(q,1) ?? "",kind:text(q,2) ?? "",text:text(q,3) ?? "")
                    guard !found.contains(row), seen.insert(row).inserted, !PhoneTwinSensitive.blocks(row.text) else { continue }
                    if ranked {
                        if scores[row] != nil { continue }
                        var context = Set(Self.lookupTerms(row.text))
                        if !labels.isEmpty {
                            context.formUnion(Self.queryTerms(row.text).filter { $0.contains(" ") })
                            if context.isDisjoint(with:labels) || (!currency.isEmpty && currency.isDisjoint(with:context)) { continue }
                            if !seats.isEmpty {
                                let counts = Self.seatCounts(row.text)
                                if !counts.isEmpty && counts.isDisjoint(with:seats) { continue }
                            }
                        }
                        if let period, row.kind == "document" || !labels.isEmpty {
                            if let sourcePeriod = Self.period(row.text) {
                                if sourcePeriod.unit != period.unit { continue }
                                context.formUnion(rateWords)
                            }
                            if !topic.isEmpty && topic.isDisjoint(with:context) { continue }
                        }
                        recency[row] = sqlite3_column_int64(q,4)
                        scores[row] = context.intersection(terms.prefix(12))
                    } else { found.append(row) }
                }
            }
        }
        let guidance = labels.isEmpty && (scope != "twin" || drafting)
        if guidance { try collect("p.part=0 AND s.kind='skill' ORDER BY s.id DESC LIMIT 1") }
        if words.count > 1 { try collect("device_text MATCH ? ORDER BY t.docid DESC LIMIT 8",words.joined(separator:" AND "),ranked:true) }
        for word in words where found.count < 4 {
            let limit = word.contains(" ") && (period != nil || !currency.isEmpty || !seats.isEmpty) ? 32 : 8
            try collect("device_text MATCH ? ORDER BY t.docid DESC LIMIT \(limit)",word,ranked:true)
            if !word.contains(" ") {
                try collect("p.id IN (SELECT docid FROM device_terms WHERE device_terms MATCH ?) ORDER BY t.docid DESC LIMIT 8",word,ranked:true)
            }
        }
        let specific = words.count > 1 && scores.values.contains { $0.count >= min(3, words.count) }
        let ranked = scores.keys.sorted { a,b in
            let left = scores[a,default:[]].count, right = scores[b,default:[]].count
            return left == right ? recency[a,default:0] > recency[b,default:0] : left > right
        }
        var eligible = [DeviceSource]()
        if labels.isEmpty {
            eligible = ranked.filter { !specific || $0.kind != "document" || scores[$0,default:[]].count > 1 }
        } else {
            // Select each requested plan's strongest evidence before ties.
            var winners = Set<DeviceSource>()
            for label in labels {
                let group = ranked.filter { scores[$0]?.contains(label) == true }
                guard let first = group.first else { continue }
                if !eligible.contains(first) { eligible.append(first) }
                winners.formUnion(group.prefix { scores[$0]?.count == scores[first]?.count })
            }
            let selected = Set(eligible)
            eligible += ranked.filter { winners.contains($0) && !selected.contains($0) }
        }
        if scope == "twin" && drafting && !labels.isEmpty && !eligible.isEmpty {
            try statement(query+"p.part=0 AND s.kind='skill' ORDER BY s.id DESC LIMIT 1") { q in
                try bind(scope,to:q,at:1)
                try bind(scope,to:q,at:2)
                guard try step(q), let style = text(q,3), !PhoneTwinSensitive.blocks(style),
                      !style.contains(where: { $0.isNumber }),
                      !Self.queryTerms(style).contains(where: { $0.contains(" ") }) else { return }
                found.append(DeviceSource(scope:scope,name:text(q,1) ?? "",kind:"skill",text:style))
            }
        }
        var templates = [(source:DeviceSource, terms:Set<String>)](), repeats = [DeviceSource]()
        for item in eligible {
            if found.count == 4 { break }
            let terms = Set(Self.lookupTerms(item.text))
            let similar = terms.count >= 5 && templates.contains { other in
                other.source.kind == item.kind && other.source.scope == item.scope &&
                terms.intersection(other.terms).count * 5 >= max(terms.count,other.terms.count) * 4 &&
                terms.allSatisfy { !$0.contains(where: { $0.isNumber }) || other.terms.contains($0) }
            }
            if similar { repeats.append(item) }
            else { templates.append((item,terms)); found.append(item) }
        }
        found.append(contentsOf:repeats.prefix(4-found.count))
        if guidance {
            try collect(scope == "twin" ? "p.part=0 AND s.kind='text' ORDER BY s.id DESC LIMIT 4" :
                "p.part=0 AND s.kind IN ('skill','text') ORDER BY s.id DESC LIMIT 4")
        }
        return found
    }
}

public actor DeviceMemoryWorker {
    private let path: String
    fileprivate init(path: String) { self.path = path }

    public func export(scope: String, ids: [Int64]) throws -> Data {
        try Task.checkCancellation()
        let chat = try PhoneTwinChat(path:path)
        guard try chat.deviceSources(scope,limit:DeviceSourceBundle.maxCount+1).map({ $0.id }) == ids else {
            throw DeviceMemoryError.invalid
        }
        return try chat.deviceBundle(scope:scope).encoded()
    }

    public func store(_ bundle: DeviceSourceBundle, scope: String) throws {
        try Task.checkCancellation()
        try PhoneTwinChat(path:path).mergeDeviceBundle(bundle,scope:scope)
    }
}

// Keep desktop commands out of local lookup and the message body, before server routing.
extension DeviceSource {
    public static func allowsChatMemory(_ prompt: String) -> Bool {
        let text = prompt.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        func strip(_ prefix: String, from value: String) -> String {
            value.replacingOccurrences(of: prefix, with: "", options: [.regularExpression, .caseInsensitive])
        }
        let polite = #"^(?:(?:hãy|vui lòng|làm ơn|nhờ(?: bạn)?|giúp tôi|please|can you|could you)\s+)+"#
        let startApp = #"^(?:mở|chạy|khởi động|open|launch|start|run)\s+(?:(?:phần mềm|ứng dụng|ứng dụng kế toán|microsoft|the)\s+)*(?:misa|excel|quickbooks|word|powerpoint|outlook|finder|file explorer|notepad|photoshop|autocad|visual studio code)(?=$|[\s.,!?:])"#
        let explicitApp = #"^(?:mở|chạy|khởi động|open|start|launch|run)\s+(?:(?:the|desktop)\s+)?(?:ứng dụng|phần mềm|app(?:lication)?|program)\s+\S"#
        let localFile = #"(?:^|\s)(?:[a-z]:[\\/]|~?\/(?:Users|home|Documents|Downloads|Desktop)\/)|(?:tệp|tập tin|thư mục|file|folder) .+\.(?:xlsx?|docx?|pptx?|pdf|csv)(?=$|[\s?!,])"#
        let localAction = #"^(?:mở|chạy|cập nhật|chỉnh sửa|sửa|lưu|đối chiếu|nhập|xuất|ghi|xóa|kiểm tra|open|run|edit|update|save|reconcile|enter|import|export|delete|check)\s"#
        let localTarget = #"(?:\b(?:misa|quickbooks)\b|(?:trên|trong|vào|từ) (?:phần mềm )?(?:misa|excel)|(?:in|into|from|using) (?:microsoft )?excel\b|(?:trên|từ) (?:máy tính|desktop|ổ đĩa)\b|(?:on|from) (?:my|the) (?:computer|desktop|local drive)\b)"#
        let desktopControl = #"^(?:take (?:a )?screenshot of (?:my|the) (?:computer|desktop|laptop|mac|pc)\b|(?:click|type|scroll) .{0,100} (?:on my screen|in my browser)\b|chụp (?:ảnh )?màn hình (?:máy tính|laptop)|(?:run|execute) .{0,100} in (?:my )?(?:terminal|powershell)\b)"#
        let launchTool = #"^(?:mở|chạy|khởi động|open|launch|start|run)\s+(?:google chrome|firefox|safari|terminal|powershell)(?=$|[\s.,!?:])"#
        let fileOperation = #"^(?:find|move|rename|copy|print|install|uninstall|tìm|di chuyển|đổi tên|sao chép|in|cài đặt|gỡ cài đặt)\s"#
        let machine = #"(?:(?:on|from|in|to) (?:my|the) (?:computer|desktop|laptop|pc|mac|local drive|downloads folder|documents folder|cloud pc|cloud desktop)\b|(?:trên|từ|trong|vào) (?:laptop|thư mục downloads|máy ảo|máy tính))"#
        let web = #"(?:^(?:tìm|tìm kiếm|tra cứu|search|search the web|web search|look it up|browse the web)[\s.!?]*$)|(?:^(?:(?:hãy|thử|giúp tôi|bạn)\s+)*(?:tìm(?: kiếm)?|tra(?: cứu)?|kiểm tra)\s+(?:(?:giúp (?:tôi|mình)|thông tin)\s+)?(?:trên\s+)?(?:mạng|web|internet|google)(?:[\s,:.!?]|$))|(?:^(?:please\s+)?(?:search (?:the )?(?:web|internet|online)|web search|look (?:this |it )?up online|browse the web)(?:[\s,:.!?]|$))"#
        if text.hasPrefix("/") || text.range(of: web, options: [.regularExpression, .caseInsensitive]) != nil { return false }
        let request = strip(polite, from: text)
        let task = strip(polite, from: strip(#"^would you\s+"#, from: request))
        func matches(_ pattern: String) -> Bool {
            task.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
        }
        if request.range(of: #"^run (?:a )?word count\b"#, options: [.regularExpression, .caseInsensitive]) != nil { return true }
        if matches(startApp) || matches(explicitApp) || matches(desktopControl) || matches(launchTool) { return false }
        if matches(localAction) && matches(localTarget) { return false }
        return !((matches(localAction) || matches(fileOperation)) && (matches(machine) || matches(localFile)))
    }
}
