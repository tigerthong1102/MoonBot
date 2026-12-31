import Foundation
import SQLite3
import CryptoKit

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
            if (0x0e00...0x0eff).contains(scalar.value) || (0x1000...0x109f).contains(scalar.value) ||
                (0x1780...0x17ff).contains(scalar.value) || (0x3040...0x30ff).contains(scalar.value) || (0x3400...0x9fff).contains(scalar.value) {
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

    func indexDeviceTerms() throws {
        guard sqlite3_exec(db,"BEGIN IMMEDIATE",nil,nil,nil) == SQLITE_OK else { throw DeviceMemoryError.storage }
        do {
            if try statement("SELECT 1 FROM pragma_user_version WHERE user_version=1", { try step($0) }) {
                let query = "SELECT docid,body FROM device_text WHERE body GLOB '*[\u{0e00}-\u{0eff}\u{1000}-\u{109f}\u{1780}-\u{17ff}]*'"
                try statement(query) { rows in
                    try statement("INSERT OR REPLACE INTO device_terms(docid,terms) VALUES(?,?)") { update in
                        while try step(rows) {
                            try Task.checkCancellation()
                            sqlite3_bind_int64(update,1,sqlite3_column_int64(rows,0))
                            try bind(Self.lookupTerms(text(rows,1) ?? "").joined(separator:" "),to:update,at:2)
                            _ = try step(update)
                            sqlite3_reset(update)
                        }
                    }
                }
                guard sqlite3_exec(db,"PRAGMA user_version=2",nil,nil,nil) == SQLITE_OK else { throw DeviceMemoryError.storage }
            }
            guard sqlite3_exec(db,"COMMIT",nil,nil,nil) == SQLITE_OK else { throw DeviceMemoryError.storage }
        } catch { sqlite3_exec(db,"ROLLBACK",nil,nil,nil); throw error }
    }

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
        let sheet = Self.lastPriceHeading(input.text) != nil || input.text.components(separatedBy:.newlines).contains(where:Self.sheetCurrency)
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
            if scalar.properties.isWhitespace && (!sheet || CharacterSet.newlines.contains(scalar)) && chunk.utf8.count>960 { try append() }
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
    private static let monthlyRate = try? NSRegularExpression(pattern:#"(?:ក្នុងមួយខែ|တစ်လလျှင်|ต่อเดือน|ຕໍ່ເດືອນ|รายเดือน|月額|每月|月付|按月|毎月|(?:/\s*(?:mo|month|tháng)|(?<![\p{L}\p{M}\p{N}])(?:monthly|(?:per|a|each|every)\s+month(?!\s+ago\b)|(?:mỗi|hàng|hằng|theo)\s+tháng|(?:một|1)\s+tháng(?!\s+(?:[0-9]|trước|sau|qua|nữa|nay))|mensuellement|दर\s+महिन्याला|miesięcznie|bawat\s+buwan|மாதத்திற்கு|ਪ੍ਰਤੀ\s+ਮਹੀਨਾ|प्रति\s+महिना|kuukaudessa|kowane\s+wata|په\s+میاشت\s+کې|mensalmente|mensilmente|maandelijks|প্রতি\s+মাসে|ежемесячно|månatligen|per\s+month|pro\s+monat|प्रति\s+माह|на\s+місяць|per\s+bulan|per\s+maand|per\s+månad|pr\.?\s+måned|per\s+måned|kwa\s+mwezi|ngenyanga|പ്രതിമാസം|monatlich|mensuelle|par\s+mois|દર\s+મહિને|τον\s+μήνα|на\s+месец|mjesečno|na\s+mesec|kwa\s+ọnwa|ku\s+kwezi|ತಿಂಗಳಿಗೆ|щомісяця|por\s+mês|в\s+месяц|al\s+mese|sebulan|pe\s+lună|(?<=ron\s)lunar|(?<=lei\s)lunar|lunar(?=\s+[0-9.,]+\s+(?:de\s+)?(?:ron|lei))|měsíčně|havonta|месечно|mesačne|ji['’]atti|ամսական|mensual|mensuel|mensile|bulanan|ماهیانه|al\s+mes|در\s+ماه|شهريًا|ماہانہ|bishii|mensal|ماهانه|aylık|לחודש|నెలకు|айына|oyiga|თვეში|मासिक|شهريا|මසකට|lóṣù|ayda|сард|شهري|በወር|매월|월간|월별))(?![\p{L}\p{M}\p{N}]))"#)
    private static let annualRate = try? NSRegularExpression(pattern:#"(?:ក្នុងមួយឆ្នាំ|တစ်နှစ်လျှင်|ต่อปี|ຕໍ່ປີ|รายปี|年額|年間(?=料金|価格|費用|プラン)|每年|年付|按年|毎年|(?:/\s*(?:yr|year|năm)|(?<![\p{L}\p{M}\p{N}])(?:annual(?:ly)?|yearly|(?:per|a|each|every)\s+(?:year|annum)(?!\s+ago\b)|(?:mỗi|hàng|hằng|theo)\s+năm|(?:một|1)\s+năm(?!\s+(?:[0-9]|trước|sau|qua|nữa|nay))|kowace\s+shekara|సంవత్సరానికి|annuellement|annualmente|प्रति\s+वर्ष|bawat\s+taon|anualmente|per\s+tahun|প্রতি\s+বছর|ஆண்டிற்கு|ਪ੍ਰਤੀ\s+ਸਾਲ|τον\s+χρόνο|на\s+година|kwa\s+mwaka|sannadkii|waggaatti|წელიწადში|പ്രതിവർഷം|په\s+کال\s+کې|jaarlijks|per\s+year|pro\s+jahr|all['’]anno|per\s+jaar|दर\s+वर्षी|દર\s+વર્ષે|vuodessa|godišnje|ngonyaka|ku\s+mwaka|ವರ್ಷಕ್ಕೆ|jährlich|annuelle|ежегодно|por\s+ano|rocznie|setahun|годишње|na\s+leto|kwa\s+afọ|տարեկան|a\s+l['’]any|वार्षिक|щорічно|annuale|tahunan|årligen|al\s+año|par\s+an|на\s+рік|yıllık|در\s+سال|سنويًا|سالانہ|per\s+år|pr\.?\s+år|évente|lọ́dún|жылына|yiliga|annuel|سالانه|в\s+год|pe\s+an|ročně|වසරකට|ročne|anual|سنويا|לשנה|በዓመት|ildə|жилд|سنوي|매년|연간|연별))(?![\p{L}\p{M}\p{N}]))"#)
    private static let currencySymbols = ["€":"eur","₫":"vnd","£":"gbp","₹":"inr","₩":"krw","฿":"thb","₽":"rub","₺":"try","₪":"ils","₱":"php","₦":"ngn","₴":"uah","₡":"crc","₲":"pyg","₭":"lak","₮":"mnt","₸":"kzt","₾":"gel","₼":"azn","₵":"ghs","৳":"bdt","៛":"khr","؋":"afn"]
    private static let currencyAmount = try? NSRegularExpression(pattern:#"(?:[0-9]\s*([a-z]{3}\b|(?!\$)\p{Sc})|(\b[a-z]{3}|(?!\$)\p{Sc})(?=\s*[0-9]))"#)
    private static func priceEvidence(_ text:String) -> Bool {
        let value = text.lowercased()
        let pattern = #"\p{Sc}\s*[0-9]|[0-9]\s*(?:\p{Sc}|đ|円|/(?:mo|yr|month|year))|^\s*[0-9]+(?:[.,][0-9]+)?\s*(?:monthly|yearly|annually)\b|\bfree\b|miễn phí|(?:\b(?:prices?|costs?|fees?|charges?|pay|paid)\b|giá)\s*(?:is|of|:|=)?\s*[0-9]"#
        if value.range(of:pattern,options:.regularExpression) != nil ||
            period(value)?.rest.range(of:pattern,options:.regularExpression) != nil { return true }
        return hasCurrencyAmount(value)
    }
    private static func hasCurrencyAmount(_ value:String, wanted:Set<String>? = nil, fallback:String? = nil) -> Bool {
        let codes = currencyAmount?.matches(in:value,range:NSRange(value.startIndex...,in:value)) ?? []
        return codes.contains { match in
            let slot = match.range(at:1).location == NSNotFound ? 2 : 1
            guard let range = Range(match.range(at:slot),in:value) else { return false }
            let token = value[range].lowercased()
            if let wanted { return wanted.contains(currencySymbols[token] ?? token) }
            if (token == "¥" || token == "￥") && (fallback == "jpy" || fallback == "cny") { return false }
            return token.count != 3 || Locale.commonISOCurrencyCodes.contains(token.uppercased())
        }
    }
    private static let billed = try? NSRegularExpression(pattern:#"(?<![\p{L}\p{M}])(?:charged|billed|payable|invoiced|billing|payments?|rates?|fees?|prices?|pricing|costs?|subscriptions?|giá|thanh toán|tính phí|thu phí|factur(?:é(?:e?s?)?|ad[oa]s?|ation|at[ăa]?|are)|faturad[oa]s?|cobrad[oa]s?|abgerechnet|abrechnung|berechnet|fatturat[oaie]|fatturazione|gefactureerd|geïncasseerd|fakturer(?:as|es|ing|t)|laskutetaan|rozliczan[ey]|оплата|оплачивается|взимается|сплачується|účtován[ao]?|faturalandırılır|ditagih|dikenakan bayaran|babayaran)(?![\p{L}\p{M}])|請求|收费|收費|计费|計費|청구|เรียกเก็บเงิน|शुल्क"#)
    private static let featureSchedule = try? NSRegularExpression(pattern:#"\b(?:monthly|annual|yearly)\s+(?:(?:usage\s+)?(?:reports?|updates?|newsletters?|meetings?|summaries|summary|reviews?|emails?|backups?|webinars?)\b)|(?:báo cáo|cập nhật|bản tin|sao lưu)\s+(?:mỗi|hàng|hằng)\s+(?:tháng|năm)"#)
    private static func barePeriod(_ text:String) -> Bool {
        guard let rate = period(text) else { return false }
        return rate.rest.rangeOfCharacter(from:.alphanumerics) == nil
    }

    private static func period(_ text: String, desired:Period? = nil, priced:Bool? = nil) -> (unit:Period, rest:String)? {
        guard let monthlyRate, let annualRate else { return nil }
        var value = text.precomposedStringWithCompatibilityMapping.lowercased().replacingOccurrences(of:"_",with:" ")
            .replacingOccurrences(of:#"tháng\s+1\s+năm"#,with:"tháng năm",options:.regularExpression)
        if desired != nil {
            let requireCharge = priced ?? priceEvidence(value)
            if requireCharge || value.contains("every") || value.contains("each") {
                let parts = value.replacingOccurrences(of:#"[;!?。！？；\r\n]+|(?:,|\.(?!(?<=\bpr\.)\s+(?:måned|år)(?![\p{L}\p{N}])))(?=\s)|\s+(?:includes?|including|plus|with|and|comes with|bao gồm|kèm|và)\s+"#,with:"\0",options:.regularExpression)
                let segments = parts.components(separatedBy:"\0").filter { !$0.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty }
                value = segments.enumerated().map { index, raw in
                    if requireCharge && index > 0 && barePeriod(raw) && priceEvidence(segments[index-1]) && period(segments[index-1]) == nil { return raw }
                    var part = raw
                    if requireCharge {
                        part = featureSchedule?.stringByReplacingMatches(in:raw,range:NSRange(raw.startIndex...,in:raw),withTemplate:" ") ?? raw
                    }
                    let range = NSRange(part.startIndex...,in:part)
                    if billed?.firstMatch(in:part,range:range) != nil || priceEvidence(part) { return part }
                    if !requireCharge { return part.replacingOccurrences(of:#"\b(?:every|each)\s+(?:month|year|annum)\b"#,with:" ",options:.regularExpression) }
                    let rest = monthlyRate.stringByReplacingMatches(in:part,range:range,withTemplate:" ")
                    return annualRate.stringByReplacingMatches(in:rest,range:NSRange(rest.startIndex...,in:rest),withTemplate:" ")
                }.joined(separator:" ")
            }
        }
        if desired == nil {
            value = featureSchedule?.stringByReplacingMatches(in:value,range:NSRange(value.startIndex...,in:value),withTemplate:" ") ?? value
        }
        let range = NSRange(value.startIndex...,in:value)
        let monthly = monthlyRate.stringByReplacingMatches(in:value,range:range,withTemplate:" ")
        let annual = annualRate.stringByReplacingMatches(in:value,range:range,withTemplate:" ")
        if let desired, monthly != value && annual != value {
            return (desired, annualRate.stringByReplacingMatches(in:monthly,range:NSRange(monthly.startIndex...,in:monthly),withTemplate:" "))
        }
        if monthly != value && annual == value { return (.month,monthly) }
        if annual != value && monthly == value { return (.year,annual) }
        return nil
    }

    private static let seats = try? NSRegularExpression(pattern:#"(?:^|[^\p{L}\p{N}.,+–—-])([0-9]{1,7})[\s-]+(?:users?|seats?|người(?:\s+dùng)?)(?![\p{L}\p{N}])"#)
    private static let seatStart = #"(?<![\p{L}\p{N}.,\p{Sc}])"#
    private static let seatUnit = #"[\s-]+(?:users?|seats?|người(?:\s+dùng)?)(?![\p{L}\p{N}])"#
    private static let minimum = #"(?:(?:at least|minimum(?: of)?|tối thiểu)\s+([0-9]{1,7})|([0-9]{1,7})\s*\+)"#
    private static let maximum = #"(?:up to|at most|maximum(?: of)?|tối đa|đến)\s+([0-9]{1,7})"#
    private static let standaloneCap = try? NSRegularExpression(pattern:#"^(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)\s*[:：]?\s*(?:supports?\s+)?\#(maximum)\#(seatUnit)[.。]?$"#)
    private static let seatJoin = seatUnit + #"(?:\s*[,;/]\s*|\s+)(?:(?:and|but|và|nhưng)\s+)?(?:(?:requires?|supports?|allows?|yêu cầu|cho phép)\s+)?"#
    private static let lowerFirst = try? NSRegularExpression(pattern:seatStart + minimum + seatJoin + maximum + "(?=" + seatUnit + ")")
    private static let upperFirst = try? NSRegularExpression(pattern:seatStart + maximum + seatJoin + minimum + "(?=" + seatUnit + ")")
    private static let betweenSeats = try? NSRegularExpression(pattern:seatStart + #"(?:between|từ)\s+([0-9]{1,7})\s+(?:and|và)\s+([0-9]{1,7})"# + "(?=" + seatUnit + ")")
    private static let seatBand = try? NSRegularExpression(pattern:seatStart + #"(?:([0-9]{1,7})\s*(?:[-‐‑–—]|to|through|đến)\s*([0-9]{1,7})|"# + minimum + "|" + maximum + ")" + seatUnit)

    private static func normalizeSeats(_ text:String) -> String {
        var value = text.precomposedStringWithCanonicalMapping.lowercased()
        for (pattern, replacement) in [(betweenSeats,"$1-$2"),(lowerFirst,"$1$2-$3"),(upperFirst,"$2$3-$1")] {
            value = pattern?.stringByReplacingMatches(in:value,range:NSRange(value.startIndex...,in:value),withTemplate:replacement) ?? value
        }
        return value
    }

    private static func seatLimits(_ text:String) -> (low:Int,high:Int)? {
        guard let hits = seatBand?.matches(in:text,range:NSRange(text.startIndex...,in:text)), !hits.isEmpty else { return nil }
        var low = 0, high = Int.max
        for hit in hits {
            func count(_ index:Int) -> Int? {
                guard let range = Range(hit.range(at:index),in:text) else { return nil }
                return Int(text[range])
            }
            low = max(low,count(1) ?? count(3) ?? count(4) ?? 0)
            high = min(high,count(2) ?? count(5) ?? Int.max)
        }
        return (low,high)
    }

    private static func seatCounts(_ text:String) -> Set<String> {
        let normalized = normalizeSeats(text)
        let value = (seatBand?.stringByReplacingMatches(in:normalized,range:NSRange(normalized.startIndex...,in:normalized),withTemplate:" ") ?? normalized) as NSString
        let matches = seats?.matches(in:value as String, range:NSRange(location:0,length:value.length)) ?? []
        return Set(matches.map { value.substring(with:$0.range(at:1)) })
    }

    private static func thaiSubjects(_ text:String) -> Set<String> {
        guard text.unicodeScalars.contains(where:{ (0x0e01...0x0e2e).contains($0.value) }) else { return [] }
        var result = Set<String>()
        text.enumerateSubstrings(in:text.startIndex..., options:.byWords) { word,_,_,_ in
            if let word, word.unicodeScalars.contains(where:{ (0x0e01...0x0e2e).contains($0.value) }),
               !["ราคา","เท่าไร","เท่าไหร่","ของ"].contains(word) { result.insert(word) }
        }
        return result
    }

    private static func offerClauses(_ text:String, source:Bool = false) -> [String] {
        func split(_ value:String, _ pattern:String) -> [String] {
            value.replacingOccurrences(of:pattern,with:"\0",options:.regularExpression).components(separatedBy:"\0")
        }
        func multiple(_ part:String) -> Bool { queryTerms(source ? offerSubject(part) : part).filter { $0.contains(" ") }.count > 1 }
        let value = normalizeSeats(text).replacingOccurrences(of:#"((?:^|\s)(?:for|cho|của)\s+[\p{L}][\p{L}\p{M}\p{N}'’&-]*(?:\s+[\p{L}][\p{L}\p{M}\p{N}'’&-]*){0,6}?)\s+(?:and|và)\s+(?!(?:plan|model|tier|series|sku|gói|goi|for|cho|của|up|at|requires?|supports?|includes?|monthly|yearly|annual|annually|per|from|in|giá)(?![\p{L}]))(?=\p{L})"#,with:"$1 & ",options:.regularExpression)
            .replacingOccurrences(of:#"(?<=\b(?:19|20)[0-9]{2})(?:\s*,\s*(?:(?:and|or|và|hoặc)\s+)?|\s+(?:and|or|và|hoặc)\s+)(?=(?:19|20)[0-9]{2}\b(?:[ \t]*(?:$|[.,;!?\r\n])|\s+(?:only|and|or|và|hoặc)\b))"#,with:" & ",options:.regularExpression)
        var clauses = [String]()
        for part in split(value,#"[;!?。！？；\r\n]|\.(?!(?<=\bpr\.)\s+(?:måned|år)(?![\p{L}\p{N}]))(?=\s)|,(?![0-9])|\s+(?:vs\.?|versus|and|or|và|so với|hoặc)\s+"#) {
            guard multiple(part) else { clauses.append(part); continue }
            for piece in split(part,#"\s+với\s+"#) {
                clauses += multiple(piece) ? split(piece,#"(?=(?<![\p{L}\p{N}])(?:plan|tier|series|sku|model|gói|goi)[\s./:_‐‑–-]+(?:[a-z]|[0-9]+)(?![\p{L}\p{N}]))"#) : [piece]
            }
        }
        return clauses
    }

    private static let rateHeading = try? NSRegularExpression(pattern:#"^\s*((?:monthly|annual|yearly)\s+(?:prices?|pricing|rates?|fees?)|giá (?:hàng|mỗi) (?:tháng|năm))\s*:\s*"#)
    private static let sheetTitle = try? NSRegularExpression(pattern:#"^(?:(?:monthly|annual|yearly)\s+(?:prices?|pricing|rates?|fees?)|giá (?:hàng|mỗi) (?:tháng|năm))\s*:$"#,options:.caseInsensitive)
    private static func lastPriceHeading(_ value:String) -> String? {
        for raw in value.components(separatedBy:.newlines).reversed() where raw.contains(":") {
            let line = raw.trimmingCharacters(in:.whitespaces)
            if sheetTitle?.firstMatch(in:line,range:NSRange(line.startIndex...,in:line)) != nil { return line }
        }
        return nil
    }
    private static let currencyHeading = try? NSRegularExpression(pattern:#"^(?:currency\s*[:=]|(?:all\s+)?(?:prices?|fees?|costs?|rates?|amounts?|pricing)\s|giá\s)"#,options:.caseInsensitive)
    private static func currencyDefault(_ line:String) -> Bool {
        line.hasSuffix(":") || currencyHeading?.firstMatch(in:line,range:NSRange(line.startIndex...,in:line)) != nil
    }
    private static func sheetCurrency(_ line:String) -> Bool {
        guard let code = field(currencyLine,line.lowercased()) else { return false }
        return Locale.commonISOCurrencyCodes.contains(code.uppercased())
    }
    private static func sheetRestriction(_ line:String) -> Bool {
        let value = normalizeSeats(line)
        return value.range(of:#"\b(?:vat|gst|tax(?:es)?|surcharges?|fees?|refund(?:s|able|ed|ing)?|discounts?|payment terms|due (?:on|within|in)|billed (?:monthly|annually|yearly))\b|thuế|phụ phí|hoàn tiền"#,options:.regularExpression) != nil ||
            sheetCurrency(line) || seatLimits(value) != nil || !seatCounts(value).isEmpty || !calendarYears(value).isEmpty || field(customer,value) != nil
    }
    private static func lastSheetCurrency(_ page:String,firstPage:Bool) -> String? {
        var beforeRows = firstPage, currency:String?
        for raw in page.components(separatedBy:.newlines) {
            let line = raw.trimmingCharacters(in:.whitespaces)
            if line.hasSuffix(":"), lastPriceHeading(line) != nil { beforeRows = true }
            else if (beforeRows || currencyDefault(line)) && sheetCurrency(line) { currency = line }
            else if beforeRows && queryTerms(line).contains(where: { $0.contains(" ") }) { beforeRows = false }
        }
        return currency
    }
    private func followingParts(_ source:Int64,_ part:Int64) throws -> String {
        var full = ""
        try statement("SELECT t.body FROM device_parts p JOIN device_text t ON t.docid=p.id WHERE p.source=? AND p.part>? ORDER BY p.part LIMIT 2") { q in
            sqlite3_bind_int64(q,1,source)
            sqlite3_bind_int64(q,2,part)
            while try step(q) { full += text(q,0) ?? "" }
        }
        return full
    }
    private func pricePassage(_ original:String, source:Int64, part:Int64, wanted:[String], split:String?) throws -> String? {
        var body = original
        if let split {
            guard part > 0, let code = split.split(separator:" ").last,
                  original.lowercased().hasPrefix(code) else { return nil }
            let previous = try statement("SELECT t.body FROM device_parts p JOIN device_text t ON t.docid=p.id WHERE p.source=? AND p.part=?") { q -> String in
                sqlite3_bind_int64(q,1,source); sqlite3_bind_int64(q,2,part-1)
                return try step(q) ? text(q,0) ?? "" : ""
            }
            let tail = (previous.components(separatedBy:.newlines).last ?? "").drop(while: { $0.isWhitespace })
            guard tail.last?.isWhitespace == true, tail.allSatisfy({ $0.isLetter || $0.isWhitespace }),
                  Self.queryTerms(String(tail)+code).contains(split) else { return nil }
            body = String(tail)+original
        }
        guard !wanted.isEmpty, Self.queryTerms(body).contains(where:wanted.contains) else { return split == nil ? original : nil }
        var heading:String?, currency:String?, rateFirst = false, checkEarlier = false
        if part > 0 {
            try statement("SELECT t.body,p.part FROM device_parts p JOIN device_text t ON t.docid=p.id WHERE p.source=? AND p.part<? AND (p.part=0 OR instr(t.body,':')>0 OR instr(t.body,'=')>0 OR t.body LIKE '% in %' OR instr(t.body,'bằng')>0) ORDER BY p.part DESC") { q in
                sqlite3_bind_int64(q,1,source); sqlite3_bind_int64(q,2,part)
                while try step(q) {
                    try Task.checkCancellation()
                    let page = text(q,0) ?? "", indexPart = sqlite3_column_int64(q,1)
                    let rate = checkEarlier || heading == nil ? Self.lastPriceHeading(page) : nil
                    let declaration = checkEarlier || currency == nil ? Self.lastSheetCurrency(page,firstPage:indexPart==0) : nil
                    if rate == nil && declaration == nil { continue }
                    let following = try followingParts(source,indexPart)
                    let lines = page.components(separatedBy:.newlines)
                    func block(_ title:String) -> [String] {
                        guard let i = lines.lastIndex(where:{ $0.trimmingCharacters(in:.whitespaces) == title }) else { return [] }
                        let tail = lines.dropFirst(i+1).joined(separator:"\n") + following
                        return tail.components(separatedBy:.newlines).map { $0.trimmingCharacters(in:.whitespaces) }
                            .prefix { Self.lastPriceHeading($0) == nil && !Self.queryTerms($0).contains(where:{ $0.contains(" ") }) }.filter { !$0.isEmpty }
                    }
                    if checkEarlier {
                        // A currency on the next page can still be part of this title's introduction.
                        guard declaration != nil || rate.map({ block($0).contains(where:Self.sheetCurrency) }) == true else { continue }
                        (heading,rateFirst) = (heading?.components(separatedBy:"\n").first,false)
                        break
                    }
                    if let rate {
                        let intro = block(rate), terms = intro.prefix { !Self.sheetCurrency($0) }
                        rateFirst = terms.count < intro.count
                        let position = lines.lastIndex { $0.trimmingCharacters(in:.whitespaces) == rate } ?? 0
                        let marker = lines.lastIndex { $0.trimmingCharacters(in:.whitespaces) == declaration } ?? -1
                        let replaced = currency != nil || marker > position
                        // A row before the first currency does not end the billing title's terms.
                        if replaced && !rateFirst && !terms.isEmpty {
                            rateFirst = Self.lastSheetCurrency(lines.prefix(position).joined(separator:"\n"),firstPage:indexPart==0) == nil
                            checkEarlier = rateFirst && indexPart > 0
                        }
                        heading = !rateFirst && replaced ? rate : ([rate]+terms).joined(separator:"\n")
                        if currency == nil, let code = intro.dropFirst(terms.count).first, declaration == code || position > marker {
                            currency = ([code]+intro.dropFirst(terms.count+1).filter(Self.sheetRestriction)).joined(separator:"\n")
                        }
                    }
                    if let declaration, currency == nil {
                        let terms = block(declaration).prefix { !Self.sheetCurrency($0) }.filter(Self.sheetRestriction)
                        currency = ([declaration]+terms).joined(separator:"\n")
                    }
                    if !checkEarlier && heading != nil && currency != nil { break }
                }
            }
        }
        if split != nil && heading == nil && currency == nil { return nil }
        if heading == nil, currency == nil, Self.lastPriceHeading(body) == nil, Self.lastSheetCurrency(body,firstPage:part==0) == nil {
            let lines = body.components(separatedBy:.newlines), first = lines[0].trimmingCharacters(in:.whitespaces)
            if part>0 && Self.sheetCurrency(first) && !Self.currencyDefault(first) { body = lines.dropFirst().joined(separator:"\n") }
            guard body.last?.isNewline == true, let last = lines.last(where:{ !$0.isEmpty }), Self.priceEvidence(last), Self.queryTerms(last).contains(where:wanted.contains),
                  let detail = try followingParts(source,part).components(separatedBy:.newlines).first?.trimmingCharacters(in:.whitespaces),
                  Self.sheetCurrency(detail), !Self.currencyDefault(detail) else { return body }
            var keep = false
            let excerpt = lines.filter { line in
                let ids = Self.queryTerms(line).filter { $0.contains(" ") }
                if !ids.isEmpty { keep = ids.contains(where:wanted.contains) }
                return keep && !line.isEmpty
            }.joined(separator:"\n") + "\n" + detail
            return excerpt.utf8.count <= 1200 ? excerpt : nil
        }
        let full = body + (try followingParts(source,part))
        guard part>0 || full != body else { return body }
        var rows = [String](), lead = [String](), included:String?, selected = false, billingIntro:Bool?, beforeRows = part == 0, offset = 0
        for line in full.components(separatedBy:.newlines) {
            let continuation = offset >= body.utf8.count
            offset += line.utf8.count + 1
            let clean = line.trimmingCharacters(in:.whitespaces)
            if clean.isEmpty { continue }
            let billing = clean.hasSuffix(":") && Self.lastPriceHeading(clean) != nil
            let starts = billingIntro != nil || beforeRows || Self.currencyDefault(clean)
            if billing || (starts && Self.sheetCurrency(clean)) {
                if continuation { break }
                if billing { heading = clean; rateFirst = currency == nil }
                else {
                    if billingIntro == true || currency == nil { rateFirst = true }
                    else if !rateFirst { heading = heading?.components(separatedBy:"\n").first }
                    currency = clean
                }
                (billingIntro,selected) = (billing,false)
                continue
            }
            let ids = Self.queryTerms(line).filter { $0.contains(" ") }
            let prefix = beforeRows && heading == nil && currency == nil && Self.sheetRestriction(clean)
            if ids.isEmpty && billingIntro == nil && !Self.priceEvidence(clean) {
                let recipient = Self.offerRecipient(clean)
                if selected && (clean.hasSuffix(":") || clean.hasSuffix("：")) && recipient != nil { selected = false }
                if !selected && (prefix || recipient != nil) { lead.append(clean) }
            }
            if !ids.isEmpty {
                if continuation { break }
                if ids.contains(where:wanted.contains) { rows += lead }
                lead.removeAll()
                (beforeRows,billingIntro,selected) = (false,nil,ids.contains(where:wanted.contains))
                if selected {
                    let context = (rateFirst ? [heading,currency] : [currency,heading]).compactMap { $0 }.joined(separator:"\n")
                    if !context.isEmpty && included != context { rows.append(context); included = context }
                }
            }
            if billingIntro == true { heading?.append("\n" + clean) }
            else if billingIntro == false && Self.sheetRestriction(clean) { currency?.append("\n" + clean) }
            if selected { rows.append(line) }
        }
        if rows.isEmpty { return body }
        let excerpt = rows.joined(separator:"\n")
        if excerpt.utf8.count <= 1200 { return excerpt }
        let compact = excerpt.components(separatedBy:.newlines).filter { line in
            let value = Self.normalizeSeats(line)
            let remainder = value.replacingOccurrences(of:#"\bdiscounts?\b(?:\s*[:=]?\s*(?:(?:\p{Sc}|[a-z]{3})\s*)?[0-9]+(?:[.,][0-9]+)*(?:\s*(?:\p{Sc}|[a-z]{3}))?\s+off\b)?"#,with:" ",options:.regularExpression)
            return value == remainder || Self.queryTerms(line).contains(where:{ $0.contains(" ") }) || Self.sheetRestriction(remainder) || Self.priceEvidence(remainder)
        }.joined(separator:"\n")
        return compact.utf8.count <= 1200 ? compact : nil
    }
    private static let currencyLine = try? NSRegularExpression(pattern:#"^\s*(?:(?:all\s+)?(?:(?:prices?|fees?|costs?|rates?|amounts?|pricing)\s+(?:(?:are|is|shown|quoted|listed)\s+)*|(?:billed|charged|invoiced|payable|quoted)\s+)?in\s+|currency\s*[:=]\s*|(?:giá|thanh toán)\s+bằng\s+)([a-z]{3})\s*[:.]?\s*$"#)
    private static let alternative = try? NSRegularExpression(pattern:#"(?<!\b(?:plan|tier|model|series|sku|gói|goi))(?:/|\()\s*(?=(?:\p{Sc}\s*|[a-z]{3}\s*)?[0-9])"#)
    private static func priceOptions(_ raw:String) -> [String] {
        var clause = raw, options = [String]()
        if let i = raw.firstIndex(of:"("), period(String(raw[..<i])) != nil, priceEvidence(String(raw[..<i])) { clause.insert(";",at:i) }
        var start = clause.startIndex
        let separators = (alternative?.matches(in:clause,range:NSRange(clause.startIndex...,in:clause)) ?? []).compactMap { Range($0.range,in:clause) }
        for (i,range) in separators.enumerated() {
            let left = String(clause[start..<range.lowerBound])
            let end = i+1 < separators.count ? separators[i+1].lowerBound : clause.endIndex
            let quote = String(clause[range.upperBound..<end]).replacingOccurrences(of:#"(?:;\s*)?\([^()]*\)"#,with:" ",options:.regularExpression).prefix { $0 != "(" }
            let freeSeats = quote.range(of:#"^\s*[0-9]+(?:\s*[-–]\s*[0-9]+)?[\s-]+(?:users?|seats?|người(?:\s+dùng)?)\s+(?:(?:is|are)\s+)?free\b(?:\s+\p{L}+ly)?(?=\s*(?:$|[).,;:]|(?:in|for|from|until|through|per|monthly|yearly|annually)\b))"#,options:.regularExpression) != nil
            if !priceEvidence(left) || (!freeSeats && !priceEvidence(quote.replacingOccurrences(of:#"\bfree\b"#,with:" ",options:.regularExpression))) { continue }
            options.append(left); start = range.upperBound
        }
        return options + [String(clause[start...])]
    }
    private static func sourceClauses(_ text:String, offersOnly:Bool = true) -> [String] {
        var parts = [String](), defaults = [Int:String](), rates = [Int:String]()
        var heading:String?, rate:String?, rateTerms = "", currencyTerms = "", billingIntro:Bool?, rateFirst = false
        let rows = text.replacingOccurrences(of:#"([,;；][ \t]*)currency[ \t]*[:=][ \t]*(?=[a-z]{3}\b)"#,with:"$1billed in ",options:[.regularExpression,.caseInsensitive])
        for clause in offerClauses(rows,source:offersOnly).flatMap(priceOptions) {
            var part = clause
            if let title = field(rateHeading,clause), let colon = clause.firstIndex(of:":") {
                (rate,rateTerms,billingIntro,rateFirst) = (title,"",true,heading == nil)
                part = String(clause[clause.index(after:colon)...])
            }
            let clean = part.trimmingCharacters(in:.whitespacesAndNewlines)
            if clean.isEmpty { continue }
            let code = field(currencyLine,part).flatMap { Locale.commonISOCurrencyCodes.contains($0.uppercased()) ? $0 : nil }
            if let code, billingIntro != nil || currencyDefault(clean) || !parts.contains(where:{ priceEvidence($0) || queryTerms($0).contains(where:{ $0.contains(" ") }) }) {
                if billingIntro == true { rateFirst = true } else if !rateFirst { rateTerms = "" }
                (heading,currencyTerms,billingIntro) = (code,"",false)
                continue
            }
            if (rate != nil || heading != nil) && queryTerms(part).contains(where:{ $0.contains(" ") }) {
                (billingIntro,part) = (nil,rateTerms + currencyTerms + part)
            } else if let billingIntro, !priceEvidence(part) && sheetRestriction(part) {
                if billingIntro { rateTerms += part + ", " } else { currencyTerms += part + ", " }
                continue
            }
            if let quote = parts.last, code != nil || billed?.firstMatch(in:part,range:NSRange(part.startIndex...,in:part)) != nil || barePeriod(part),
               !queryTerms(part).contains(where:{ $0.contains(" ") }), !priceEvidence(part), priceEvidence(quote),
               code != nil || (period(part) != nil && period(quote) == nil) {
                if let code { defaults[parts.count-1] = code } else { parts[parts.count-1] += " " + part }
                continue
            }
            if let heading { defaults[parts.count] = heading }
            if let rate { rates[parts.count] = rate }
            parts.append(part)
        }
        for (i,code) in defaults {
            let part = parts[i]
            if priceEvidence(part), !hasCurrencyAmount(part,fallback:code), part.range(of:#"\b(?:in|bằng)\s+[a-z]{3}\b"#,options:.regularExpression) == nil {
                parts[i] += " " + code
            }
        }
        for (i,title) in rates where priceEvidence(parts[i]) && period(parts[i]) == nil {
            parts[i] += "; " + title
        }
        for i in parts.indices {
            let detail = parts[i]
            guard seatLimits(detail) != nil, !priceEvidence(detail), !bothPlans(detail), !allPlans(detail) else { continue }
            if i+1 < parts.count, !queryTerms(parts[i+1]).contains(where:{ $0.contains(" ") }),
               priceEvidence(parts[i+1]), seatLimits(parts[i+1]) == nil, seatCounts(parts[i+1]).isEmpty {
                parts[i+1] = detail + "; " + parts[i+1]
                parts[i] = ""
            } else if i > 0, !queryTerms(detail).contains(where:{ $0.contains(" ") }), priceEvidence(parts[i-1]) {
                parts[i-1] += "; " + detail
                parts[i] = ""
            }
        }
        parts.removeAll(where: { $0.isEmpty })
        guard let first = parts.firstIndex(where:{ queryTerms($0).contains(where:{ $0.contains(" ") }) }), first > 0 else { return parts }
        var start = first
        while start > 0 {
            let lead = parts[start-1]
            if priceEvidence(lead) || (seatLimits(lead) == nil && seatCounts(lead).isEmpty && calendarYears(lead).isEmpty && field(customer,lead) == nil) { break }
            start -= 1
        }
        if start < first { parts[first] = parts[start...first].joined(separator:", ") }
        return Array(parts.dropFirst(first))
    }

    private static let currencyCodes = Locale.commonISOCurrencyCodes.joined(separator:"|").lowercased()
    private static let customer = try? NSRegularExpression(pattern:#"(?:^|\s)(?:for|cho|của)\s+(?!\#(allPlansPattern)|\#(bothPlansPattern))(?!(?:up to|at most|at least|maximum(?: of)?|minimum(?: of)?|tối đa|tối thiểu|đến)\s+[0-9])(?!(?:plan|tier|series|sku|model|gói|goi)\s+(?:[a-z]|[0-9]+)(?![\p{L}\p{N}]))([\p{L}][\p{L}\p{M}\p{N}'’&-]*(?:\s+(?:&\s+)?[\p{L}][\p{L}\p{M}\p{N}'’&-]*){0,7}?)(?=\s+(?:(?:only|exclusively|(?:(?:và|&)\s+)?(?:(?:chưa|đã|không)\s+)?(?:bao\s+)?gồm\s+(?:vat|thuế)|(?:(?:and|&)\s+)?(?:exclud(?:es|ing)|includ(?:es|ing))\s+(?:vat|tax)|costs?|prices?|at|is|giá|pays?|in|with|for|per|from|monthly|annually|annual|yearly|mỗi|hàng)(?![\p{L}\p{N}])|(?:\#(currencyCodes))\s*[0-9]|[0-9\p{Sc}])|\s*(?:[?!.;,:]|$))"#)
    private static func field(_ pattern:NSRegularExpression?, _ text:String) -> String? {
        guard let hit = pattern?.firstMatch(in:text,range:NSRange(text.startIndex...,in:text)),
              let range = Range(hit.range(at:1),in:text) else { return nil }
        return String(text[range])
    }
    private static let calendarYear = try? NSRegularExpression(pattern:#"(?<![\p{Sc}\p{L}\p{N}])(?<!\b(?!all\b)(?:\#(currencyCodes))\s{1,8})(?<!\p{Sc}\s{1,8})(?:19|20)[0-9]{2}(?![\p{L}\p{N}]|\s*(?:users?|seats?|người|円|đ|(?:\#(currencyCodes))\b(?!\s*\d)|\p{Sc}(?!\s*\d)|/(?:mo|yr|month|year)))"#)
    private static func calendarYears(_ text:String) -> Set<String> {
        let matches = calendarYear?.matches(in:text,range:NSRange(text.startIndex...,in:text)) ?? []
        return Set(matches.map { (text as NSString).substring(with:$0.range) })
    }
    private static func matchesSchedule(_ text:String, _ query:String) -> Bool {
        let lower = query.lowercased()
        for feature in featureSchedule?.matches(in:lower,range:NSRange(lower.startIndex...,in:lower)) ?? [] {
            if !text.lowercased().contains((lower as NSString).substring(with:feature.range)) { return false }
        }
        return true
    }
    private static let sharedPlan = #"(?:plan|tier|gói|goi)\s+(?:[a-z]|[0-9]+)"#
    private static let predicateSentence = #"(?:(?!\.(?!(?<=\bpr\.)\s+(?:måned|år)(?![\p{L}\p{N}]))(?=\s|$))[^;!?。！？；\r\n])+"#
    private static let allPlansPattern = #"(?<!\p{L})(?:(?:tất\s+cả(?:\s+các)?|mọi)\s+gói|all\s+(?:plans|tiers|packages))(?![\p{L}\p{N}])"#
    private static func allPlans(_ text:String) -> Bool {
        text.range(of:"(?i)" + allPlansPattern,options:.regularExpression) != nil
    }
    private static let bothPlansPattern = #"(?:^\s*(?:both|cả\s+(?:hai|2))|(?<!\p{L})(?:cả\s+(?:hai|2)\s+gói|both\s+(?:plans|tiers|packages)))(?![\p{L}\p{N}])"#
    private static func bothPlans(_ text:String) -> Bool {
        text.range(of:"(?i)" + bothPlansPattern,options:.regularExpression) != nil
    }
    private static let sharedContinuation = #"[.;!?。！？；\r\n]\s*(?:both|cả hai|chỉ cho|tối đa|tối thiểu|chưa gồm|chưa bao gồm)(?!\s+\#(sharedPlan)\b)\s+\#(predicateSentence)"#
    private static let sharedPredicate = #"(?:^|(?<=[.;:!?。！？；\r\n]))([ \t\u00a0]*(?:giá\s+(?:mua|bán)\s+)?)(?:(?:both|cả hai)\s+)?(\#(sharedPlan))\s+(?:and|or|và|hoặc)\s+(\#(sharedPlan))(?:\s*[:：]\s*|[\s\u00a0]+)(\#(predicateSentence)(?:\#(sharedContinuation))*)"#
    private static func offerSupports(_ text:String, unit:Period?, plans:Set<String>, requested:[String:Set<String>], currency:Set<String>, query:String) -> Bool {
        func normalizeCode(_ value:String) -> String {
            guard value.contains("ALL"), let code = try? NSRegularExpression(pattern:#"(?:(?<!\b[Ff][Oo][Rr]\s)|(?=ALL[ \t]+[0-9]{4}\s+(?i:(?:per|each|a|billed|charged|monthly|annual(?:ly)?|yearly))\b))\bALL[ \t]+(?=(?:19|20)[0-9]{2}\b)(?![0-9]{4}\s+(?i:(?:(?:monthly|annual|yearly)\s+)?(?:renewals?|orders?|users?|seats?|subscriptions?))\b)"#) else { return value }
            let result = NSMutableString(string:value)
            for hit in code.matches(in:value,range:NSRange(value.startIndex...,in:value)).reversed() {
                let prefix = offerClauses((value as NSString).substring(to:hit.range.location)).last ?? ""
                if !priceEvidence(prefix) { result.replaceCharacters(in:hit.range,with:"ALL") }
            }
            return result as String
        }
        let providerSubject = try? NSRegularExpression(pattern:#"\b(?:plans?|tiers?|subscriptions?|packages?|memberships?|options?|services?|products?|accounts?)(?:\s+(?:[a-z]|[0-9]+))?\s+(?:from|at|of)\s+(.+)"#,options:.caseInsensitive)
        let providerName = try? NSRegularExpression(pattern:#"^([\p{L}\p{N}\p{M}’\x27&-]+(?:\s+(?:&\s+)?\p{Lu}\p{Ll}[\p{L}\p{M}\p{N}’\x27-]*)*)"#)
        func provider(_ part:String) -> String? { field(providerSubject,part).flatMap { field(providerName,$0)?.lowercased() } }
        let questions = query.replacingOccurrences(of:#"[!?。！？]|\.(?=\s)"#,with:"?",options:.regularExpression).components(separatedBy:"?").drop(while:{ !queryTerms($0).contains(where:{ $0.contains(" ") }) })
        let named = questions.first.flatMap(provider)
        let featureQuery = questions
            .filter { queryTerms($0).contains(where:{ $0.contains(" ") }) || ((named == nil || (provider($0) ?? named) == named) && $0.range(of:#"^\s*(?:does|do|did|will|would|can|could|is|are)\s+(?!(?:it|they|either|both|this|that|these|those|i|we|you|each|one|any|all|there)\b)(?!(?:(?:the|my|our|your|their|its|a|an)\s+)?(?:(?:current|existing|same|first|second|new|selected|two)\s+)?(?:plans?|tiers?|subscriptions?|packages?|memberships?|options?|services?|products?|accounts?|one|former|latter|monthly|annual|yearly)\b(?!(?:\s+[\p{L}’\x27-]+){1,2}\s+(?:at|from|of)\s+\p{L}))"#,options:[.regularExpression,.caseInsensitive]) == nil) }.joined(separator:"; ").lowercased()
        var clients = [String:String]()
        var target:String?, offered:String?, introductory:String?
        var byPlan = [String:[String]](), shared = [String]()
        let comparison = Set(queryTerms(query).filter { $0.contains(" ") }).count > 1
        if comparison || field(customer,query.lowercased()) != nil {
            for part in offerClauses(query) {
                target = queryTerms(part).first(where:{ $0.contains(" ") }) ?? target
                if target == nil && featureQuery.contains(part.trimmingCharacters(in:.whitespacesAndNewlines)) { shared.append(part) }
                if comparison, let target { byPlan[target,default:[]].append(part) }
                if let name = field(customer,part) {
                    if let target { clients[target] = name } else { introductory = name }
                }
            }
        }
        let allYears = calendarYears(normalizeCode(query).lowercased())
        let byIdentity = !allYears.isEmpty || introductory != nil || !clients.isEmpty
        let schedule = !matchesSchedule("",featureQuery)
        if !schedule && !comparison && !byIdentity && unit == nil && requested.isEmpty && currency.isEmpty { return true }
        var years = allYears, codes = currency, billing = unit
        let priced = priceEvidence(text)
        let asksPrice = query.range(of:#"\b(?:prices?|pricing|costs?|fees?|rates?|how much)\b|giá|bao nhiêu"#,options:[.regularExpression,.caseInsensitive]) != nil
        let needsAmount = byIdentity && unit == nil && currency.isEmpty && asksPrice && priced
        let rawOffers = normalizeCode(text.precomposedStringWithCanonicalMapping).lowercased()
        func allowsSharedTerms(_ ids:[String],_ terms:String) -> Bool {
            if priceEvidence(terms) { return true }
            let recipient = field(customer,terms)
            let cap = seatLimits(normalizeSeats(terms))
            for label in ids where plans.contains(label) {
                if let client = clients[label] ?? introductory, let recipient, client != recipient { return false }
                if let cap, let sizes = requested[label], sizes.compactMap(Int.init).allSatisfy({ $0 < cap.low || $0 > cap.high }) { return false }
            }
            return true
        }
        if plans.count == 1, let id = plans.first, let singleClient = clients[id] ?? introductory {
            var excluded = false
            for term in offerClauses(rawOffers,source:true) {
                let ids = queryTerms(offerSubject(term)).filter { $0.contains(" ") }
                if !ids.isEmpty && (priceTitle(term).range(of:conditionalPlan,options:.regularExpression) == nil || priceEvidence(term)) {
                    if excluded && ids.contains(id) { return false }
                    break
                }
                if priceEvidence(term) { break }
                if let intended = field(customer,term), intended != singleClient { excluded = true }
            }
        }
        if let pattern = try? NSRegularExpression(pattern:sharedPredicate) {
            let body = rawOffers as NSString
            for hit in pattern.matches(in:rawOffers,range:NSRange(location:0,length:body.length)) {
                let terms = body.substring(with:hit.range(at:4))
                let labels = body.substring(with:hit.range(at:2))+" "+body.substring(with:hit.range(at:3))
                if !allowsSharedTerms(queryTerms(labels),terms) { return false }
            }
        }
        let offers = rawOffers.replacingOccurrences(of:sharedPredicate,with:"$1$2 $4;$3 $4",options:.regularExpression)
        var pending = plans, counts = Set<String>()
        var provisional = false
        var plan:String?, limit:(low:Int,high:Int)?
        var dates = Set<String>()
        let offersOnly = asksPrice || unit != nil || !currency.isEmpty || !requested.isEmpty
        let clauses = sourceClauses(offers,offersOnly:offersOnly)
        func subject(_ part:String) -> String? {
            queryTerms(offersOnly ? offerSubject(part) : part).first(where:{ $0.contains(" ") })
        }
        if schedule {
            var sections = [String:[String]](), current:String?
            for clause in clauses {
                current = subject(clause) ?? current
                if let current { sections[current,default:[]].append(clause) }
            }
            if !shared.isEmpty && !matchesSchedule(plans.flatMap { sections[$0] ?? [] }.joined(separator:" "),shared.joined(separator:" ")) { return false }
            for id in plans {
                if !matchesSchedule(sections[id]?.joined(separator:" ") ?? "",byPlan[id]?.joined(separator:" ") ?? featureQuery) { return false }
            }
        }
        var previous:String?, joint = false, globalTerms = false
        for clause in clauses {
            if let id = subject(clause) {
                if plan != id { previous = plan }
                joint = false
                globalTerms = false
                if let plan, provisional { pending.remove(plan) }
                let terms = byPlan[id]?.joined(separator:"; ")
                let local = terms.map { currency.intersection(lookupTerms($0)) } ?? []
                let localYears = terms.map { calendarYears($0) } ?? []
                codes = local.isEmpty ? currency : local
                years = localYears.isEmpty ? allYears : localYears
                billing = unit ?? terms.flatMap { period($0)?.unit }
                plan = id; counts.removeAll(); limit = nil; offered = nil; dates.removeAll(); provisional = false
            } else if globalTerms || allPlans(clause) {
                globalTerms = true
                if !allowsSharedTerms(Array(plans),clause) { return false }
            } else if let previous, let plan, joint || bothPlans(clause) {
                joint = true
                if !allowsSharedTerms([previous,plan],clause) { return false }
            }
            guard let plan, pending.contains(plan) else { continue }
            let nextDates:Set<String> = years.isEmpty ? [] : calendarYears(clause)
            let recipient = field(customer,clause)
            let anotherPrice = (provisional || needsAmount) && priceEvidence(clause)
            let yearHeading = !dates.isEmpty && nextDates.contains(clause.trimmingCharacters(in:.whitespaces))
            if provisional && (yearHeading || (anotherPrice && (requested[plan] == nil || !counts.isEmpty || limit != nil))) {
                pending.remove(plan)
                provisional = false
                continue
            }
            let seats = seatCounts(clause), cap = seatLimits(clause)
            let qualifiesPrice = provisional && !anotherPrice && (cap != nil || !seats.isEmpty || !nextDates.isEmpty || recipient != nil) && period(clause) == nil
            if !qualifiesPrice {
                if !nextDates.isEmpty { dates = nextDates }
                offered = recipient ?? offered
            }
            let activeYears = nextDates.isEmpty ? dates : nextDates
            let activeClient = recipient ?? offered
            if qualifiesPrice || cap != nil || !seats.isEmpty { provisional = false }
            if !seats.isEmpty || cap != nil { counts = seats; limit = cap }
            if needsAmount && !anotherPrice && !qualifiesPrice { continue }
            if let wanted = requested[plan], !counts.isEmpty && counts.isDisjoint(with:wanted) { continue }
            if let limit, let wanted = requested[plan],
               wanted.allSatisfy({ let n = Int($0) ?? 0; return n < limit.low || n > limit.high }) { continue }
            if !activeYears.isEmpty && years.isDisjoint(with:activeYears) { continue }
            let client = clients[plan] ?? introductory
            if let client, let activeClient, client != activeClient { continue }
            if !qualifiesPrice && !codes.isEmpty && codes.isDisjoint(with:lookupTerms(clause)) && !hasCurrencyAmount(clause,wanted:codes) { continue }
            if let billing, !qualifiesPrice, period(clause,desired:billing,priced:priced || asksPrice)?.unit != billing { continue }
            if (!years.isEmpty && activeYears.isEmpty) || (client != nil && activeClient == nil) ||
                (requested[plan] != nil && counts.isEmpty && limit == nil) { provisional = true }
            else { pending.remove(plan) }
        }
        if let plan, provisional { pending.remove(plan) }
        return pending.isEmpty
    }

    private static func seatsByPlan(_ text:String, _ labels:[String], question:Bool = true, wanted:[String:Set<String>] = [:]) -> [String:Set<String>] {
        let quantities = seatCounts(text)
        guard !labels.isEmpty && (!quantities.isEmpty || !wanted.isEmpty) else { return [:] }
        if question && labels.count > 1 && quantities.count == 1 &&
            text.lowercased().range(of:#"\bboth\s+(?:plans?|tiers?|models?)\b|\b(?:seats?|users?)\s+(?:each|for both)\b|\beach\s+(?:plan|tier|model)\b|cả hai|mỗi gói"#,options:.regularExpression) != nil &&
            text.range(of:#"[?!.;]\s*\S"#,options:.regularExpression) == nil {
            return Dictionary(uniqueKeysWithValues:Set(labels).map { ($0,quantities) })
        }
        var result = [String:Set<String>](), intro = Set<String>()
        var plan:String?
        for part in question ? offerClauses(text) : sourceClauses(text) {
            plan = queryTerms(question ? part : offerSubject(part)).first(where:{ $0.contains(" ") }) ?? plan
            var counts = seatCounts(part)
            guard let plan else { intro.formUnion(counts); continue }
            if let requested = wanted[plan], let bounds = seatLimits(part) {
                counts.formUnion(requested.filter { let n = Int($0) ?? 0; return n >= bounds.low && n <= bounds.high })
            }
            if !counts.isEmpty && labels.contains(plan) { result[plan,default:[]].formUnion(counts) }
        }
        if result.isEmpty && !intro.isEmpty && (labels.count == 1 || question && text.lowercased().range(of:#"\b(?:both|each|compare|vs|versus)\b|cả hai|so sánh|^\s*(?:for|cho)\s+[0-9]+"#,options:.regularExpression) != nil) {
            for id in labels { result[id] = intro }
        }
        return result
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
        let search = query.precomposedStringWithCanonicalMapping
        let request = search.trimmingCharacters(in:.whitespacesAndNewlines).range(of:#"(?i)^(?:nhắn|dặn)\s"#,options:.regularExpression) != nil
        let focus = request ? search.replacingOccurrences(of:#"(?i)^\s*(?:nhắn|dặn)\s+(?:(?:cho\s+)?(?:khách(?:\s+hàng)?|(?:đội|nhóm)(?:\s+kinh\s+doanh)?)\s+(?=giá\s+bán\b)|(?:đội|nhóm|cho)\s+)"#,with:"",options:.regularExpression)
            .replacingOccurrences(of:#"(?i)(?<![\p{L}\p{N}])bản\s+địa(?=\s+hóa)(?![\p{L}\p{N}])"#,with:"địa",options:.regularExpression)
            .replacingOccurrences(of:#"(?i)(?<![\p{L}\p{N}])(?:cách(?=\s+(?:dịch|hỗ trợ|chuyển))|và|để|nhé)(?![\p{L}\p{N}])"#,with:" ",options:.regularExpression) : search
        let terms = lookupTerms(focus.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty ? query : focus)
        let topics = terms.count > 1 ? terms.filter { !fillerTerms.contains($0) } : terms
        let names = topics.filter { !priceTerms.contains($0) }
        if !labels.isEmpty {
            let parts = Set(labels.flatMap { $0.components(separatedBy:" ") })
            return labels + names.filter { !parts.contains($0) }
        }
        return !names.isEmpty && !Set(topics).isDisjoint(with: ["price","cost","gia","nhieu","much"]) ? names : topics
    }

    private static let customerClaim = #"(?i)(?:^|[\r\n\f\u2028\u2029“"„«;；,，]|(?<=[.!?。！？:：])|(?<=\h)[–—-]|\h+(?:and|và)(?=\h))\h*(?:(?:#{1,6}|[-+>•]|\d{1,6}[.)])[ \t]+)?(?:(?:(?:the|a) )?(?:customer|buyer|client)\s+(?:(?:claims?|says?|wrote)\b|(?:requests?|e-?mail|message)(?=\s*:))|khách(?: hàng)?\s+(?:nói|yêu cầu|cho rằng))"#

    private static func approvalPolicy(_ text:String) -> Bool {
        text.precomposedStringWithCanonicalMapping.range(of:#"(?i)\b(?:polic(?:y|ies)|requires? (?:manager )?approval|approval (?:is )?required|only (?:after|if|when|with))\b|chính sách|cần phê duyệt|chỉ (?:sau|khi)"#,options:.regularExpression) != nil
    }

    private static let purchaseAnnotation = try? NSRegularExpression(pattern:#"(?i)\h*[(（]\h*giá\h+mua\h*(?:là|[:=])?\h*(?:(?:\#(currencyCodes)|\p{Sc}|đ)\h*)?[0-9]+(?:[.,\h][0-9]+)*(?:\h*(?:\#(currencyCodes)|\p{Sc}|đ))?\h*[)）]"#)

    private static let policyAmount = #"(?i)(?<!\p{L})(?:phụ (?:phí|thu)|giảm giá|chiết khấu|phí|thuế|surcharges?|discounts?|fees?|tax)(?!\p{L})"#
    private static let conditionalPlan = #"(?i)^(?:nếu|khi)\s+"#
    private static let offerPrefix = #"(?i)^(?:nếu|khi|chỉ|cho|dành cho|áp dụng|riêng|với|mua kèm|trả trước|thanh toán|for|only|if|when|with)(?!\p{L})"#
    private static let ownerLabel = #"(?i)^(?:(?:#{1,6}|[-+>•]|\d{1,6}[.)])[ \t]+)?(?:chủ|người bán|owner|seller|policy|chính sách)\s*[:：]"#

    private static func ownerLines(_ lines:[String]) -> [String] {
        let separators = CharacterSet.whitespaces.union(CharacterSet(charactersIn:";；,，.!?。！？:：—–-"))
        var paragraph = false
        var closing: Character?
        var result = [String]()
        for original in lines {
            var line = original.precomposedStringWithCanonicalMapping.trimmingCharacters(in:.whitespaces)
            if closing == nil && paragraph && (line.isEmpty || line.range(of:ownerLabel,options:.regularExpression) != nil ||
                line.range(of:#"(?i)^(?:#{1,6}\s|(?:policy|chính sách|quy định|phản hồi của chủ)\b)"#,options:.regularExpression) != nil) {
                paragraph = false
            }
            while true {
                if closing == nil && !paragraph {
                    guard let claim = line.range(of:customerClaim,options:.regularExpression) else {
                        result.append(line)
                        break
                    }
                    let prefix = String(line[..<claim.lowerBound]).trimmingCharacters(in:.whitespaces)
                    if !prefix.isEmpty { result.append(prefix) }
                    let wrapped = "“«\"".contains(line[claim.lowerBound])
                    line = String(line[(wrapped ? claim.lowerBound : claim.upperBound)...])
                    paragraph = !wrapped && !line.contains(where:{ "“«\"".contains($0) }) &&
                        !(line.last.map { ".!?。！？;；".contains($0) } ?? false)
                }
                if paragraph, closing == nil, let first = line.first, "“«\"".contains(first) { paragraph = false }
                var resumed = false
                for index in line.indices {
                    let mark = line[index]
                    if closing == nil && ".!?。！？;；,，—–-".contains(mark) {
                        let tail = line[line.index(after:index)...].drop(while:\.isWhitespace)
                        if tail.range(of:ownerLabel,options:.regularExpression) != nil {
                            paragraph = false
                            line = String(tail)
                            resumed = true
                            break
                        }
                    } else if closing == nil {
                        if mark == "“" { closing = "”" }
                        else if mark == "«" { closing = "»" }
                        else if mark == "\"" { closing = mark }
                    } else if closing == mark {
                        closing = nil
                        let tail = line[line.index(after:index)...].drop(while: { $0.unicodeScalars.allSatisfy(separators.contains) })
                        if tail.range(of:ownerLabel,options:.regularExpression) != nil {
                            line = String(tail)
                            paragraph = false
                            resumed = true
                            break
                        }
                    }
                }
                if !resumed { break }
            }
        }
        return result
    }

    private static func priceTitle(_ line:String) -> String {
        priceLine(line).replacingOccurrences(of:#"^(?:(?:[-+>•]|\d{1,6}[.)])\h+)+"#,with:"",options:.regularExpression)
    }

    private static let mixedPriceTitle = #"(?i)(?<!\p{L})giá\s+(?:mua\s*(?:và|hay|hoặc|so với|[&/,，;；|–—-])\s*(?:giá\s+)?bán|bán\s*(?:và|hay|hoặc|so với|[&/,，;；|–—-])\s*(?:giá\s+)?mua)(?!\p{L})"#
    private static let englishSale = #"(?:sale|selling|retail)[ \t]+prices?\b"#
    private static let saleTitle = #"(?i)^(?:#{1,6}\s*)?(?:(?:bảng\s+)?giá\s+bán(?!\p{L})|bán\s*[:：]|\#(englishSale))"#
    private static let planSaleTitle = #"(?i)^(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)\s*[:：-]?\s+(?:giá\s+)?bán(?!\p{L})"#
    private static let saleColumn = #"(?i)^\|?\s*["“]?(?:(?:tên\s+)?(?:gói|sản phẩm)|plan|tier|model|series|sku)["”]?\s*[,，;；|\t](?:.*[,，;；|\t])?\s*["“]?\s*giá\s+bán(?!\p{L})"#

    private static func ownerPriceText(_ text:String, includePurchase:Bool) -> String? {
        // Resolve the speaker before splitting costs away from the rest of a sentence.
        let original = text.split(omittingEmptySubsequences:false,whereSeparator:\.isNewline).map(String.init)
        let quoted = priceLine(text).range(of:customerClaim,options:.regularExpression) != nil
        let owner = quoted ? ownerLines(original.map(priceLine)).joined(separator:"\n") : text
        // Keep the subject before the colon when the next value is an explicit sale.
        let offers = includePurchase ? owner : owner.precomposedStringWithCanonicalMapping
            .replacingOccurrences(of:pairedOffer,with:"$1\n",options:.regularExpression)
        let lines = offers.split(omittingEmptySubsequences:false,whereSeparator:\.isNewline).map { raw -> String in
            let value = String(raw)
            guard !includePurchase, priceTitle(value).range(of:internalCost,options:.regularExpression) != nil else { return value }
            let paired = value.replacingOccurrences(of:pairedCost,with:"$1Giá mua",options:.regularExpression)
            guard paired.range(of:internalCost,options:.regularExpression) != nil else { return paired }
            return paired.replacingOccurrences(of:internalBoundary,with:"\n",options:.regularExpression)
        }.flatMap { $0.components(separatedBy:"\n") }
        var owned = [String]()
        var table = false, mixed = false
        for line in lines {
            let value = priceTitle(line)
            if !includePurchase {
                if value.range(of:internalCost,options:.regularExpression) != nil {
                    let publicPart = line.replacingOccurrences(of:internalAnnotation,with:"",options:.regularExpression)
                    if publicPart.range(of:internalCost,options:.regularExpression) == nil && priceEvidence(publicPart) {
                        owned.append(publicPart)
                    } else { owned.append("Giá mua:") }
                    continue
                }
                if value.range(of:mixedPriceTitle,options:.regularExpression) != nil {
                    mixed = true
                    continue
                }
                if mixed {
                    if value.range(of:#"(?i)\bgiá\s+mua\b"#,options:.regularExpression) != nil { continue }
                    if ![saleTitle,planSaleTitle,saleColumn].contains(where:{ value.range(of:$0,options:.regularExpression) != nil }) {
                        if value.range(of:ownerLabel,options:.regularExpression) != nil && !priceEvidence(value) { owned.append(line) }
                        continue
                    }
                    mixed = false
                }
                if table && value.isEmpty { continue }
                if value.rangeOfCharacter(from:CharacterSet(charactersIn:",，;；|\t")) == nil {
                    table = false
                } else if value.range(of:#"(?i)\bgiá\s+mua\b"#,options:.regularExpression) != nil {
                    if !priceEvidence(value) { table = true }
                } else if table && [saleTitle,planSaleTitle,saleColumn].contains(where:{ value.range(of:$0,options:.regularExpression) != nil }) {
                    table = false
                }
                if table { continue }
            }
            if value.range(of:#"(?i)^(?:ví dụ|examples?)\s*[:：]$"#,options:.regularExpression) != nil { continue }
            if !includePurchase && value.range(of:#"(?i)[(（][^()（）]*\bgiá\s+mua\b"#,options:.regularExpression) != nil {
                guard let cleaned = purchaseAnnotation?.stringByReplacingMatches(in:value,range:NSRange(value.startIndex...,in:value),withTemplate:""),
                      cleaned.range(of:#"(?i)[(（][^()（）]*\bgiá\s+mua\b"#,options:.regularExpression) == nil else { return nil }
                owned.append(cleaned)
            } else {
                owned.append(line)
            }
        }
        return owned == original ? text : owned.joined(separator:"\n").trimmingCharacters(in:.whitespacesAndNewlines)
    }

    private static func priceLine(_ line:String) -> String {
        line.precomposedStringWithCanonicalMapping
            .replacingOccurrences(of:#"(?<![\p{L}\p{N}])[*_]+|[*_]+(?![\p{L}\p{N}])"#,with:"",options:.regularExpression)
            .trimmingCharacters(in:.whitespaces)
    }

    private static func offerSubject(_ raw:String) -> String {
        let line = priceLine(raw)
        guard let dependency = line.range(of:#"(?i)(?<!\p{L})(?:kèm(?:\s+(?:với|theo))?|(?:(?:chỉ|áp\s+dụng)\s+(?:khi|nếu)|phải|cần|yêu\s+cầu|bắt\s+buộc)(?:\s+(?:đã|đang))?(?:\s+(?:mua|có|dùng|sử\s+dụng|đăng\s+ký|kích\s+hoạt))?|requires?|(?:only|bundled|purchased|combined|paired)\s+with)\s+(?=(?:gói|goi|plan|tier|model|series|sku)(?!\p{L}))"#,options:.regularExpression) else { return line }
        return String(line[..<dependency.lowerBound])
    }

    private static func saleClauses(_ row:String, includePurchase:Bool) -> [(line:String,start:Bool)] {
        let sentences = row.precomposedStringWithCanonicalMapping
            .replacingOccurrences(of:#"[;；]\h*|(?<=[.!?。！？])\h+"#,with:"\n",options:.regularExpression)
            .components(separatedBy:"\n")
        let clauses = sentences.flatMap { sentence -> [(line:String,start:Bool)] in
            if (bothPlans(sentence) || allPlans(sentence)) &&
                sentence.range(of:#"(?i)\bgiá\s+mua\b"#,options:.regularExpression) == nil &&
                !queryTerms(sentence).contains(where:{ $0.contains(" ") }) { return [(sentence,true)] }
            // A conjunction starts a new offer. Only a comma can attach a leading
            // condition to the following plan within a sentence.
            let offers = sentence.replacingOccurrences(of:#"(?i)\h+(?:vs\.?|versus|and|or|và|so với|hoặc)\h+(?=giá\h+(?:bán|mua)\h+(?:gói|goi|plan|tier|model|series|sku)\b)|(?<!\h)(?<!(?:gói|goi|plan|tier|model|series|sku)\h{1,12}(?:[a-z]|\d{1,16}))\h+(?:vs\.?|versus|and|or|và|so với|hoặc)\h+(?=(?:giá\h+(?:bán|mua)\b|(?:gói|goi|plan|tier|model|series|sku)\h+(?:[a-z]|\d+)\b))"#,with:"\n",options:.regularExpression)
            return offers.components(separatedBy:"\n").flatMap { offer in
                offer.replacingOccurrences(of:#"(?<!\p{N})[,，]\h*|[,，](?!\p{N})\h*"#,with:"\n",options:.regularExpression)
                    .components(separatedBy:"\n").enumerated().map { ($0.element,$0.offset == 0) }
            }
        }
        guard clauses.count > 1 else { return clauses }
        var title:String?
        var previous = [String]()
        return clauses.map { line, start in
            let value = priceTitle(line).replacingOccurrences(of:#"^#{1,6}\s+"#,with:"",options:.regularExpression)
            let plans = queryTerms(offerSubject(value)).filter { $0.contains(" ") }
            defer { previous = plans }
            if value.range(of:ownerLabel,options:.regularExpression) != nil ||
                value.range(of:conditionalPlan,options:.regularExpression) != nil { title = nil }
            if value.range(of:#"(?i)\bgiá\h+(?:mua|bán)\b"#,options:.regularExpression) != nil {
                title = value.range(of:#"(?i)^(?:bảng\h+)?giá\h+(?:mua|bán)\b(?:\h*[(（][^()（）]+[)）]|\h+[a-z]{3}(?=\h*[:：]))?(?:\h*[:：](?=\h*\S)|(?=\h+gói\b))"#,options:.regularExpression).map { String(value[$0]) }
            } else if let title, !plans.isEmpty || priceEvidence(value) {
                if plans == previous && !plans.isEmpty && (includePurchase || !title.lowercased().contains("mua")) { return (line,start) }
                return (title + " " + value,start)
            }
            return (line,start)
        }
    }

    private static let pricedPlan = try? NSRegularExpression(pattern:#"(?i)^(?:giá\s+mua\s*[:：]?\s*)?((?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|[0-9]+))\s*[:：=-]?\s*(?:giá\s+mua\s*[:：=]?\s*)?(?:là\s+)?(?:(?:[a-z]{3}|\p{Sc})\s*)?\d[\d.,]*(?:\s*(?:[a-z]{3}|\p{Sc}|đ))?[.;；,，]?$"#)

    private static func offerRecipient(_ line:String) -> String? {
        field(customer,priceTitle(line).lowercased().replacingOccurrences(of:"，",with:","))
    }
    private static func offerNamed(_ line:String) -> Bool {
        queryTerms(offerSubject(line)).contains(where:{ $0.contains(" ") })
    }
    private static func clientSheet(_ text:String) -> (lines:[String],rows:[(index:Int,client:String,subject:String)]) {
        let lines = text.replacingOccurrences(of:#"[\r\n\f\u2028\u2029]+|(?<=[.!?。！？;；])\s+"#,with:"\n",options:.regularExpression)
            .components(separatedBy:"\n")
        var rows = [(index:Int,client:String,subject:String)]()
        for (index,line) in lines.enumerated() {
            guard let client = offerRecipient(line) else { continue }
            var next = index+1
            while next < lines.count {
                let value = priceTitle(lines[next]).lowercased()
                if !value.isEmpty && sheetTitle?.firstMatch(in:value,range:NSRange(value.startIndex...,in:value)) == nil &&
                    field(currencyLine,value) == nil { break }
                next += 1
            }
            if offerNamed(line) { rows.append((index,client,line)) }
            else if let last = priceTitle(line).last, !".!?。！？;；,，".contains(last),
                    next < lines.count && offerNamed(lines[next]) && offerRecipient(lines[next]) == nil {
                rows.append((index,client,lines[next]))
            }
        }
        return (lines,rows)
    }

    private static func clientOffers(_ text:String, query:String, targets:[String] = []) -> String {
        let (lines,rows) = clientSheet(text)
        // A standalone customer heading applies through the block, even to later plans.
        guard rows.contains(where:{ $0.subject != lines[$0.index] }) || Set(rows.map { $0.client }).count > 1 else { return text }
        let scoped = rows.indices.contains { i in
            if targets.isEmpty { return true }
            let row = rows[i]
            let next = i+1 < rows.count ? rows[i+1].index : lines.count
            let end = row.subject == lines[row.index] ? row.index+1 : next
            return lines[row.index..<end].contains { queryTerms(offerSubject($0)).contains(where:targets.contains) }
        }
        let wanted = offerRecipient(query)
        let starts = Dictionary(uniqueKeysWithValues:rows.map { ($0.index,$0.client) })
        var selected = Set<Int>()
        var headings = [String:Int](), defaults = [String:Int]()
        var lastPlan = -1
        var active:String?
        var grouped = false, applies = true
        for (index,line) in lines.enumerated() {
            let value = priceTitle(line).lowercased()
            if sheetTitle?.firstMatch(in:value,range:NSRange(value.startIndex...,in:value)) != nil {
                headings["rate"] = index
                continue
            }
            if field(currencyLine,value) != nil {
                headings["currency"] = index
                continue
            }
            let named = offerNamed(line)
            if let start = starts[index] {
                if index == rows.first?.index { defaults = headings }
                // A header after the last plan can introduce this customer. Earlier
                // overrides belonged to the previous block, so restore sheet defaults.
                if grouped { headings = defaults.merging(headings.filter { $0.value > lastPlan }) { _,fresh in fresh } }
                active = start
                grouped = !named
                applies = true
            } else if named && !grouped { active = nil }
            let allowed = active == nil || (scoped && active == wanted)
            if named {
                lastPlan = index
                applies = targets.isEmpty || queryTerms(offerSubject(value)).contains(where:targets.contains)
                if allowed && applies { selected.formUnion(headings.values) }
            }
            let shared = allPlans(value) || bothPlans(value) ||
                value.range(of:#"\b(?:both|all)\s+(?:prices?|offers?|quotes?|rates?|fees?)\b|(?:mọi|tất cả(?: các)?) (?:báo giá|mức giá|ưu đãi)"#,options:.regularExpression) != nil
            if (allowed && applies) || (shared && (!grouped || allowed) && offerRecipient(line) == nil) { selected.insert(index) }
        }
        let result = lines.enumerated().compactMap { selected.contains($0.offset) ? $0.element : nil }
        if !targets.isEmpty && !result.contains(where:{ queryTerms(offerSubject($0)).contains(where:targets.contains) }) { return "" }
        return result.joined(separator:"\n").trimmingCharacters(in:.whitespacesAndNewlines)
    }

    private static func separatePlanPrices(_ text:String, simple:Bool) -> Bool {
        let sheet = clientSheet(text)
        if Set(sheet.rows.map { $0.client }).count > 1 || (simple && sheet.rows.contains(where:{ $0.subject == sheet.lines[$0.index] })) { return true }
        if !simple { return false }
        let lines = text.replacingOccurrences(of:#"(?<=[.;；])\s+"#,with:"\n",options:.regularExpression)
        var offers = 0
        for line in lines.components(separatedBy:.newlines).map(priceLine) where !line.isEmpty {
            if line.range(of:#"(?i)\bgiá\s+mua\b"#,options:.regularExpression) != nil { return false }
            if field(pricedPlan,line) != nil && priceEvidence(line) { offers += 1 }
            else if !bothPlans(line) && !allPlans(line) { return false }
        }
        return offers > 1
    }

    private static func offerLeads(_ clauses:[(line:String,start:Bool)], rows:Set<Int>) -> Set<Int> {
        var attached = Set<Int>()
        var follows = false
        for index in clauses.indices.reversed() {
            let clause = clauses[index]
            let value = priceTitle(clause.line)
            let named = queryTerms(offerSubject(value)).contains(where:{ $0.contains(" ") })
            if follows, let last = value.last, !".!?。！？;；".contains(last),
               !allPlans(value), !bothPlans(value), value.range(of:saleTitle,options:.regularExpression) == nil,
               value.range(of:#"(?i)\bgiá\s+mua\b"#,options:.regularExpression) == nil, !priceEvidence(value) {
                let introductory = named ? value.range(of:conditionalPlan,options:.regularExpression) != nil :
                    (value.range(of:offerPrefix,options:.regularExpression) != nil ||
                     field(customer,value.lowercased()) != nil || saleCondition(value))
                if introductory { attached.insert(index) }
            }
            follows = (!clause.start || rows.contains(index)) && (named || attached.contains(index))
        }
        return attached
    }

    private static let pairedOffer = #"(?im)^([^\r\n\f\u2028\u2029:：,，;；]{1,160}[:：])[ \t]*(?:giá[ \t]+(?:mua|vốn|nội[ \t]+bộ)|internal[ \t]+(?:cost|price)|cost[ \t]+price)[ \t]*[:：]?[ \t]*(?:(?:[a-z]{3}|\p{Sc})[ \t]*)?[0-9][0-9.,]*[ \t]*(?:[a-z]{3}|\p{Sc}|đồng|đ)?[ \t]*(?:[,，;；·/][ \t]*|và[ \t]+|[.。][ \t]+|[.。]?[\r\n\f\u2028\u2029]+[ \t]*)(?=giá[ \t]+bán(?!\p{L})|\#(englishSale))"#
    private static let pairedCost = #"(?i)^(\s*(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)\s*[:：]\s*)giá\s+(?:vốn|nội\s+bộ)(?=[^,，;；\n]*[,，;；]\s*giá\s+bán(?!\p{L}))"#
    private static let internalBoundary = #"(?i)(?<=[.!?。！？])\s+|[;；]\s*|[,，]\s*(?=(?:giá\s+bán|\#(englishSale)|(?:giá\s+(?:vốn|nội\s+bộ)|internal\s+(?:price|cost)|cost\s+price))(?!\p{L}))"#
    private static let internalAnnotation = #"(?i)[ \t]*[(（]\s*(?:giá\s+(?:vốn|nội\s+bộ)|internal\s+(?:price|cost)|cost\s+price)(?!\p{L})[^()（）]*\d[^()（）]*[)）]"#
    private static let internalCost = #"(?i)(?<!\p{L})(?:giá\s+(?:vốn|nội\s+bộ)|internal\s+(?:cost|price)|cost\s+price)(?!\p{L})|[(（]\s*nội\s+bộ\s*[)）]"#
    private static let closedCostList = #"(?i)^giá\s+mua\s*[:：]\s*(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)\b.*[,，]\s*(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)\b.*[.。]$"#
    private static func salePassage(_ text:String, includePurchase:Bool, requested:[String], features:Bool = false, query:String? = nil) -> String {
        guard let owned = ownerPriceText(text,includePurchase:includePurchase), !owned.isEmpty else { return "" }
        let source = query.map { clientOffers(owned,query:$0,targets:requested) } ?? owned
        if source.isEmpty { return "" }
        let rows = source.precomposedStringWithCanonicalMapping
            .replacingOccurrences(of:#"\r\n?"#,with:"\n",options:.regularExpression)
            .replacingOccurrences(of:#"(?i)([,，]|[;；](?=\h*\n\h*[*_]*(?:gói|goi|plan|tier|model|series|sku)\b))\h*\n\h*"#,with:"$1 ",options:.regularExpression)
        var clauses = [(line:String,start:Bool)]()
        var rowStarts = Set<Int>()
        var closedCosts = Set<Int>()
        for row in rows.components(separatedBy:.newlines) {
            rowStarts.insert(clauses.count)
            clauses.append(contentsOf:saleClauses(row,includePurchase:includePurchase))
            if !includePurchase && priceTitle(row).range(of:closedCostList,options:.regularExpression) != nil {
                closedCosts.insert(clauses.count)
            }
        }
        let leads = offerLeads(clauses,rows:rowStarts)
        var parents = [Bool]()
        var purchase = false, selected = true, saleList = false
        // A purchase list can continue after a newline without repeating its title.
        var purchaseOnly = false
        var qualifiers = [String]()
        var recent = [String]()
        var hasTarget = false, hasTerms = false
        var planHeading:String?, sectionHeading:String?, purchasePlan:String?
        var kept = [String]()
        var beforeSubject = true
        for (index, clause) in clauses.enumerated() {
            let (line, start) = clause
            if closedCosts.contains(index) { purchaseOnly = false }
            if start { beforeSubject = true }
            let value = priceTitle(line)
            let heading = value.hasSuffix(":") || value.hasSuffix("：")
            let depth = value.range(of:#"^#{1,6}(?=\s)"#,options:.regularExpression).map { value[$0].count } ?? 0
            let plans = queryTerms(offerSubject(value)).filter { $0.contains(" ") }
            if beforeSubject && leads.contains(index) {
                qualifiers.append(line)
                continue
            }
            if !plans.isEmpty { beforeSubject = false }
            if !requested.isEmpty && !plans.isEmpty {
                for plan in plans where recent.last != plan {
                    recent.append(plan)
                    if recent.count > 2 { recent.removeFirst() }
                }
                selected = plans.contains(where:requested.contains)
                hasTarget = hasTarget || selected
                planHeading = nil
            } else if !recent.isEmpty && allPlans(value) {
                selected = hasTarget
            } else if recent.count == 2 && bothPlans(value) {
                selected = recent.contains(where:requested.contains)
            }
            let sale = value.range(of:saleTitle,options:.regularExpression) != nil ||
                (value.range(of:#"(?i)(?<!\p{L})(?:giá|(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+))\s+bán(?!\p{L})|[:：]\s*\#(englishSale)"#,options:.regularExpression) != nil &&
                 (priceEvidence(value) || (!plans.isEmpty && heading)))
            if saleList && !plans.isEmpty && depth > 0 { parents.removeAll() }
            if !value.isEmpty { saleList = depth == 0 && sale && !priceEvidence(value) }
            if depth > 0 {
                while parents.count < depth { parents.append(purchase) }
                parents.removeLast(parents.count - depth)
                purchase = (!plans.isEmpty && purchase) || (parents[depth-1] && (depth > 1 || !plans.isEmpty))
                if purchase { sectionHeading = nil }
                if !purchase && !sale { planHeading = nil }
            }
            let cost = value.range(of:#"(?i)\bgiá\s+mua\b"#,options:.regularExpression) != nil
            if sale && plans.isEmpty, let purchasePlan { planHeading = purchasePlan+":" }
            if !value.isEmpty { purchasePlan = nil }
            if !includePurchase && !sale && cost {
                purchaseOnly = true
                qualifiers.removeAll()
                if selected && !plans.isEmpty { purchasePlan = field(pricedPlan,value) }
                if heading || (depth > 0 && !priceEvidence(value)) || value.range(of:#"(?i)\bgiá\s+mua(?:\s*(?:[(（]\s*[a-z]{3}\s*[)）]|[a-z]{3}))?\s*$"#,options:.regularExpression) != nil {
                    if depth == 0 { parents.removeAll() }
                    purchase = true
                    sectionHeading = nil
                    if selected && !plans.isEmpty {
                        guard !priceEvidence(value) else { return "" }
                        planHeading = value.replacingOccurrences(of:#"(?i)\bgiá\s+mua\b\s*"#,with:"",options:.regularExpression).trimmingCharacters(in:.whitespaces)
                    }
                }
                continue
            }
            if sale { purchase = false }
            if sale || value.range(of:ownerLabel,options:.regularExpression) != nil ||
                (purchaseOnly && !priceEvidence(value) && (saleCondition(value) || value.lowercased().contains("trả trước"))) {
                purchaseOnly = false
            }
            if (sale || cost) && heading && plans.isEmpty && !selected { sectionHeading = line }
            if purchase && selected && !plans.isEmpty && !priceEvidence(value) {
                if heading || depth > 0 || value.range(of:#"(?i)^(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)$"#,options:.regularExpression) != nil { planHeading = line }
            }
            if !selected {
                if !value.isEmpty && !(sale && plans.isEmpty && heading) { qualifiers.removeAll() }
                continue
            }
            if purchase || purchaseOnly {
                let policy = !plans.isEmpty && value.range(of:ownerLabel,options:.regularExpression) != nil &&
                    (!priceEvidence(value) || value.range(of:policyAmount,options:.regularExpression) != nil)
                if !policy { continue }
            }
            if !value.isEmpty {
                kept.append(contentsOf:qualifiers)
                qualifiers.removeAll()
            }
            if let title = sectionHeading, !value.isEmpty {
                kept.append(title)
                sectionHeading = nil
            }
            if let title = planHeading, !value.isEmpty {
                kept.append(title)
                planHeading = nil
            }
            if hasTarget && !hasTerms && !(sale && heading && plans.isEmpty) {
                // A header in this customer's retained block can supply the
                // currency for a bare amount such as "Plan A: 19".
                let sheetAmount = field(pricedPlan,value) != nil && kept.contains(where:sheetCurrency)
                hasTerms = sale || (includePurchase && cost) || sheetAmount || priceEvidence(value) ||
                    saleCondition(value) || field(customer,value.lowercased()) != nil
            }
            kept.append(line)
        }
        let unchanged = kept.elementsEqual(clauses, by:{ $0 == $1.line })
        if unchanged && source == text { return text }
        if hasTarget && !hasTerms && !features { return "" }
        if unchanged { return source }
        return kept.joined(separator:"\n").trimmingCharacters(in:.whitespacesAndNewlines)
    }

    private static func guidanceOnly(_ text:String, excludingPrices:Bool) -> Bool {
        let content = text.precomposedStringWithCanonicalMapping.lowercased().replacingOccurrences(of:#"[0-9]{1,4}\s*(?:sentences?|words?|lines?|paragraphs?|bullets?|characters?|câu|từ|dòng|đoạn|ký tự)(?![\p{L}\p{N}])"#,with:"",options:.regularExpression)
        return !text.isEmpty && !content.contains(where:\.isNumber) && !queryTerms(text).contains(where:{ $0.contains(" ") }) &&
            !(excludingPrices && priceEvidence(text.precomposedStringWithCanonicalMapping))
    }

    private static func priceVoice(_ text:String) -> String {
        text.components(separatedBy:.newlines).filter {
            guidanceOnly($0,excludingPrices:true) && priceTitle($0).range(of:#"(?i)^(?:#{1,6}\s+)?(?:ví\s+dụ|examples?)\s*[:：]$"#,options:.regularExpression) == nil
        }.joined(separator:"\n")
    }

    private static func saleCondition(_ text:String) -> Bool {
        let value = normalizeSeats(text)
        return approvalPolicy(value) || value.range(of:#"\b(?:vat|gst|tax(?:es)?|surcharges?|fees?|refund(?:s|able|ed|ing)?|discounts?|payment terms|due (?:on|within|in)|billed (?:monthly|annually|yearly)|thuế|phụ phí|hoàn tiền|điều kiện|chiết khấu|giảm giá|thời hạn)\b"#,options:.regularExpression) != nil ||
            seatLimits(value) != nil || !seatCounts(value).isEmpty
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
        let input = String(question.prefix(2048))
        let search = input.precomposedStringWithCanonicalMapping.replacingOccurrences(of:#"(?<!\b(?:[Dd]oes|[Ii]s|[Ww]ill|[Hh]as|[Cc]an|[Ww]ould|[Dd]id|[Ss]hould|[Cc]ould|[Aa]bout|[Uu]nder|[Uu]sing|[Oo]n)\s)\b(?:[Pp]lan|[Mm]odel)\s+an?(?!\s+(?:(?:and|or|vs\.?|versus|và|hoặc|so với)\s+(?:[Pp]lan|[Mm]odel|[Tt]ier|[Gg]ói)|includes?|covers?|supports?|allows?|offers?|provides?|costs?|pric(?:e|ing)|fees?|in|for|from|of|on|at|with|per|usd|eur|vnd|(?:monthly|annual(?:ly)?|yearly|renewal(?!\s+(?:for|with)\s+(?:new|existing|the|our|his|her|my|a|an|all|any)\b))(?=\s+(?:costs?|pric(?:e|ing)|fees?|rates?|charges?|(?:and|or|vs\.?|versus|và|hoặc|so với)\s+(?:[Pp]lan|[Mm]odel|[Tt]ier|[Gg]ói)|(?:with(?:out)?|before|after|incl(?:uding)?|plus|in|per|for)\s+(?:(?:[A-Z][a-z]{2,}|[A-Z]{3}|vat|gst|(?<=in )[a-z]{3}|(?<=(?:monthly|yearly|annual|annually|renewal) for )[a-z]{2,})|\d+|tax(?:es)?|fees?|discounts?|seats?|users?))\b|\s*(?:[?.!,]|$)))\b)(?=\s+\p{L})"#,with:" ",options:.regularExpression)
        let spellings = Set(search.lowercased().split { !$0.isLetter && !$0.isNumber }
            .filter { $0.first == "b" && $0.count == 3 && $0.folding(options:.diacriticInsensitive,locale:nil) == "ban" })
        let selling = spellings.contains("bán") ||
            search.range(of:#"(?i)\b\#(Self.englishSale)"#,options:.regularExpression) != nil
        let instruction = search.precomposedStringWithCanonicalMapping
        let asksPrice = instruction.range(of:#"(?i)(?<!\p{L})(?:giá|bao\s+nhiêu|prices?|pricing|costs?)(?!\p{L})"#,options:.regularExpression) != nil
        let priceRequest = asksPrice && instruction.range(of:#"(?i)^\s*(?:nhắn|dặn)\s"#,options:.regularExpression) != nil
        let buying = selling && asksPrice && instruction.range(of:#"(?i)\bgiá\s+(?:bán\s*(?:(?:và|hay|hoặc|so với)\s+|[/,]\s*))?mua\b"#,options:.regularExpression) != nil
        let connectors: Set<String> = priceRequest || buying ? ["va","hay","hoac"] : []
        let raw = Self.queryTerms(search).filter { !connectors.contains($0) }
        let period = Self.period(search)
        let labels = raw.prefix(12).filter { $0.contains(" ") }
        let purchasePlan = !selling && !labels.isEmpty && instruction.range(of:#"(?i)\bgiá\s+mua\b"#,options:.regularExpression) != nil
        let singlePrice = labels.count == 1 && instruction.range(of:#"(?i)\b(?:prices?|pricing|costs?|how much)\b"#,options:.regularExpression) != nil
        let byClient = labels.count == 1 ||
            (labels.count > 1 && Set(Self.offerClauses(instruction).compactMap(Self.offerRecipient)).count == 1)
        let seats = Self.seatsByPlan(search, labels)
        let counts = Set(seats.values.flatMap { $0 })
        let cleaned = period.map { Self.queryTerms($0.rest).filter { !Self.priceTerms.contains($0) && !Self.fillerTerms.contains($0) && !connectors.contains($0) } } ?? raw
        let topics = Array((labels + cleaned.filter { !$0.contains(" ") }).prefix(12))
        var terms = topics + raw.filter { !topics.contains($0) }
        let generic = period != nil && topics.isEmpty && search.lowercased().range(of:"price|cost|how much|giá|bao nhiêu",options:.regularExpression) != nil
        if generic {
            let aliases = ["price","pricing","cost","costs","gia"] + (period?.unit == .month ? ["monthly","month","mo","thang"] : ["annual","year","yearly","yr","nam"])
            terms += aliases.filter { !terms.contains($0) }
        }
        var topic = Set(topics)
        if !seats.isEmpty {
            topic = topic.filter { !counts.contains($0) && !["seat","seats","user","users","nguoi","dung"].contains($0) }
        }
        let tableRequested = selling && spellings.contains("bàn")
        var products = selling && !tableRequested ? topic.subtracting(["ban"]) : topic
        if buying { products.remove("mua") }
        var singleProducts = Set<String>()
        var priceList = false
        if labels.isEmpty && (priceRequest || (selling && asksPrice)) {
            let parts: [Set<String>] = instruction
                .replacingOccurrences(of:#"(?i)\bbán\b"#,with:" ",options:.regularExpression)
                .replacingOccurrences(of:#"(?i)\s+(?:và|hay|hoặc)\s+|(?<!\p{N})[,;/&+]|[,;/&+](?!\p{N})"#,with:"\n",options:.regularExpression)
                .components(separatedBy:"\n").map { part in
                    let name = priceRequest ? part
                        .replacingOccurrences(of:#"(?i)\bcho\s+khách\b.*?\bbiết\s+"#,with:" ",options:.regularExpression)
                        .replacingOccurrences(of:#"(?i)\s+cho\s+khách\b(?!.*\b(?:giá|bao\s+nhiêu|prices?|pricing|costs?)\b).*$"#,with:"",options:.regularExpression) : part
                    return products.intersection(Self.lookupTerms(name))
                }.filter { !$0.isEmpty }
            priceList = priceRequest && parts.count > 1
            if selling || priceList {
                products = Set(parts.flatMap { $0 })
                singleProducts = Set(parts.compactMap { $0.count == 1 ? $0.first : nil }.filter { $0.contains(where:\.isLetter) })
            }
        }
        let subjects = labels.isEmpty ? Self.thaiSubjects(period?.rest ?? search) : []
        let names = subjects.isEmpty ? [] : topics.filter {
            $0.range(of:#"^[a-z]{2,}$"#,options:.regularExpression) != nil &&
            !["vs","versus","compare","or","and","price","cost"].contains($0) &&
            !Locale.commonISOCurrencyCodes.contains($0.uppercased())
        }
        let chunks = search.split { !$0.isLetter }.map(String.init)
        var currency = Set<String>()
        if !labels.isEmpty {
            for (offset,token) in chunks.enumerated() where token.count == 3 {
                let introduced = token.lowercased() != "all" && offset > 0 && ["in","bằng"].contains(chunks[offset-1].lowercased())
                let code = introduced ? token.uppercased() : token
                if Locale.commonISOCurrencyCodes.contains(code) { currency.insert(code.lowercased()) }
            }
        }
        let words = terms.prefix(12).sorted { $0.count > $1.count }
            .map { "\"" + $0 + "\"" }
        let query = "SELECT s.scope,s.name,s.kind,t.body,t.docid,p.source,p.part,s.size FROM device_sources s JOIN device_parts p ON s.id=p.source JOIN device_text t ON p.id=t.docid WHERE s.scope IN (?,?) AND "
        var found = [DeviceSource]()
        var scores = [DeviceSource:Set<String>]()
        var recency = [DeviceSource:Int64]()
        var sized = [DeviceSource:Set<String>]()
        var capacityConflicts = Set<DeviceSource>()
        var salePrices = [DeviceSource:Set<String>]()
        var saleConditions = [DeviceSource:Set<String>]()
        func collect(_ condition: String, _ match: String? = nil, ranked: Bool = false, split:String? = nil) throws {
            try statement(query+condition) { q in
                try bind(scope,to:q,at:1)
                try bind(scope=="ken" ? "personal" : scope,to:q,at:2)
                if let match { try bind(match,to:q,at:3) }
                var seen = Set<DeviceSource>()
                while found.count<4, try step(q) {
                    let original = text(q,3) ?? ""
                    guard var passage = try pricePassage(original,source:sqlite3_column_int64(q,5),part:sqlite3_column_int64(q,6),wanted:labels,split:split),
                          !PhoneTwinSensitive.blocks(passage) else { continue }
                    let kind = text(q,2) ?? ""
                    if (selling && asksPrice) || purchasePlan || (labels.count == 1 && Self.separatePlanPrices(passage,simple:singlePrice)) {
                        let features = !selling && !purchasePlan && !singlePrice
                        passage = Self.salePassage(passage,includePurchase:buying || purchasePlan || features,requested:labels,features:features,query:byClient ? instruction : nil)
                        if byClient { passage = Self.clientOffers(passage,query:instruction) }
                        if !ranked && kind == "skill" { passage = Self.priceVoice(passage) }
                        if passage.isEmpty || passage.utf8.count > 1200 || (!ranked && !Self.guidanceOnly(passage,excludingPrices:true)) { continue }
                    }
                    let row=DeviceSource(scope:text(q,0) ?? "",name:text(q,1) ?? "",kind:kind,text:passage)
                    guard !found.contains(row), seen.insert(row).inserted else { continue }
                    if ranked {
                        if scores[row] != nil { continue }
                        let rate = period == nil ? nil : Self.period(row.text,desired:period?.unit)
                        let body = rate?.rest ?? row.text
                        var context = Set(Self.lookupTerms(body))
                        if selling && (row.kind != "skill" || tableRequested) && context.contains("ban") {
                            let spelling = tableRequested ? #"(?i)\bbàn\b"# : #"(?i)\bb[áa]n\b"#
                            if (tableRequested || spellings.subtracting(["bạn"]).count == 1) && body.precomposedStringWithCanonicalMapping.range(of:spelling,options:.regularExpression) == nil {
                                context.remove("ban")
                            }
                            if labels.isEmpty && context.isDisjoint(with:topic) { continue }
                        }
                        if labels.isEmpty && (priceList || (selling && asksPrice)) && !products.isEmpty && context.isDisjoint(with:products) &&
                            (row.kind != "skill" || Self.priceEvidence(body)) { continue }
                        if row.kind == "document" && !subjects.isEmpty && subjects.isDisjoint(with:Self.thaiSubjects(body)) && context.isDisjoint(with:names) { continue }
                        if row.kind != "skill" && labels.isEmpty && !Self.matchesSchedule(row.text,search) { continue }
                        if generic && row.kind != "skill" && !Self.priceEvidence(row.text) { continue }
                        if !labels.isEmpty {
                            let ids = Self.queryTerms(body).filter { $0.contains(" ") }
                            context.formUnion(ids)
                            if context.isDisjoint(with:labels) { continue }
                            if !Self.offerSupports(row.text,unit:period?.unit,plans:Set(ids).intersection(labels),requested:seats,currency:currency,query:search) {
                                // A complete, standalone cap is evidence against quoting a general
                                // price above it. Never infer this from a fragment or a priced tier.
                                guard selling && asksPrice && !buying, labels.count == 1, period == nil, currency.isEmpty,
                                      kind != "skill", row.text == original, original.utf8.count == Int(sqlite3_column_int64(q,7)),
                                      let wanted = seats[labels[0]], !wanted.isEmpty,
                                      let cap = Self.field(Self.standaloneCap,Self.priceTitle(original).lowercased()).flatMap(Int.init),
                                      wanted.allSatisfy({ (Int($0) ?? 0) > cap }) else { continue }
                                capacityConflicts.insert(row)
                            }
                            if !seats.isEmpty {
                                let offered = Self.seatsByPlan(row.text,ids,question:false,wanted:seats)
                                var mismatch = false
                                for (label,requested) in seats where ids.contains(label) {
                                    guard let available = offered[label] else { continue }
                                    if available.isDisjoint(with:requested) { mismatch = true; break }
                                    sized[row,default:[]].insert(label)
                                }
                                if mismatch { continue }
                            }
                        }
                        if let period, row.kind != "skill" || !labels.isEmpty {
                            if let rate, rate.unit != period.unit { continue }
                            if rate == nil && (!labels.isEmpty || topic.isEmpty) { continue }
                            if !topic.isEmpty && topic.isDisjoint(with:context) { continue }
                        }
                        recency[row] = sqlite3_column_int64(q,4)
                        var matches = context.intersection(topic)
                        if buying && matches.remove("mua") != nil { matches.insert("ban") }
                        if rate != nil { matches.insert("@rate") }
                        if selling && asksPrice && !labels.isEmpty {
                            var active = Set<String>()
                            for line in row.text.components(separatedBy:.newlines) {
                                let ids = Self.queryTerms(line).filter { $0.contains(" ") }
                                if !ids.isEmpty { active = Set(ids).intersection(labels) }
                                if active.isEmpty { continue }
                                if Self.saleCondition(line) { saleConditions[row,default:[]].formUnion(active) }
                                if Self.priceEvidence(line) { salePrices[row,default:[]].formUnion(active) }
                            }
                        }
                        scores[row] = matches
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
        for label in labels {
            guard let code = label.split(separator:" ").last else { continue }
            try collect("device_text MATCH ? AND p.part>0 ORDER BY t.docid DESC LIMIT 8","\"\(code)\"",ranked:true,split:label)
        }
        let specific = words.count > 1 && scores.values.contains {
            $0.count >= 3 || ($0.count >= 2 && (words.count == 2 || priceList || $0.contains("@rate")))
        }
        let unsegmented = search.range(of:#"[\u0e80-\u0eff\u1000-\u109f\u1780-\u17ff]"#,options:.regularExpression) != nil
        let bestMatch = scores.values.map(\.count).max() ?? 0
        func orderScore(_ row:DeviceSource) -> Int {
            let matches = scores[row,default:[]]
            return matches.count + (salePrices[row] != nil && !matches.contains("ban") ? 1 : 0)
        }
        let ranked = scores.keys.sorted { a,b in
            let left = orderScore(a), right = orderScore(b)
            if left == right && (salePrices[a] != nil) != (salePrices[b] != nil) { return salePrices[a] != nil }
            return left == right ? recency[a,default:0] > recency[b,default:0] : left > right
        }
        var eligible = [DeviceSource]()
        var reserved = Set<DeviceSource>()
        if labels.isEmpty {
            eligible = ranked.filter {
                let score = scores[$0,default:[]].count
                if unsegmented && bestMatch >= 2 && $0.kind == "document" { return score == bestMatch }
                return !specific || $0.kind != "document" || score > 1 || !scores[$0,default:[]].isDisjoint(with:singleProducts)
            }
        } else {
            var winners = Set<DeviceSource>()
            for label in labels {
                let matching = ranked.filter { scores[$0]?.contains(label) == true }
                let unquoted = matching.filter { $0.text.precomposedStringWithCanonicalMapping.range(of:Self.customerClaim,options:.regularExpression) == nil }
                var pool = unquoted.count != matching.count && unquoted.contains { Self.approvalPolicy($0.text) } ? unquoted : matching
                if selling && asksPrice {
                    let evidence = pool.filter { row in
                        salePrices[row]?.contains(label) == true || saleConditions[row]?.contains(label) == true ||
                            scores[row]?.contains("ban") == true
                    }
                    if !evidence.isEmpty { pool = evidence }
                }
                func qualifiers(_ row:DeviceSource) -> Set<String> { scores[row,default:[]].subtracting(labels) }
                if buying {
                    func subject(_ row:DeviceSource) -> Int { qualifiers(row).subtracting(["ban"]).count }
                    if let strongest = pool.map(subject).max() { pool = pool.filter { subject($0) == strongest } }
                }
                guard let best = pool.map({ qualifiers($0).count }).max() else { continue }
                let withoutSale = pool.compactMap { row -> Set<String>? in
                    let terms = qualifiers(row)
                    return terms.count == best && terms.contains("ban") ? terms.subtracting(["ban"]) : nil
                }
                let relevant = pool.filter { row in
                    let terms = qualifiers(row)
                    return terms.count == best || (withoutSale.contains(terms) &&
                        (salePrices[row]?.contains(label) == true || saleConditions[row]?.contains(label) == true))
                }
                let exact = relevant.filter { sized[$0]?.contains(label) == true }
                // A matching seat limit alone must not displace the actual quote.
                let priced = exact.filter { salePrices[$0]?.contains(label) == true }
                let conflicts = matching.filter(capacityConflicts.contains)
                let group: [DeviceSource]
                if !conflicts.isEmpty { group = conflicts + priced }
                else { group = exact.isEmpty || (selling && asksPrice && priced.isEmpty) ? relevant : exact }
                guard let first = group.first else { continue }
                if !eligible.contains(first) { eligible.append(first) }
                winners.formUnion(group)
            }
            reserved = Set(eligible)
            eligible += ranked.filter { winners.contains($0) && !reserved.contains($0) }
        }
        if scope == "twin" && drafting && !labels.isEmpty && !eligible.isEmpty {
            try statement(query+"p.part=0 AND s.kind='skill' ORDER BY s.id DESC LIMIT 1") { q in
                try bind(scope,to:q,at:1)
                try bind(scope,to:q,at:2)
                guard try step(q), let original = text(q,3), !PhoneTwinSensitive.blocks(original) else { return }
                let saleOnly = selling && asksPrice && !buying
                let owned = Self.salePassage(original,includePurchase:!saleOnly,requested:[])
                let style = (selling && asksPrice) || purchasePlan ? Self.priceVoice(owned) : owned
                guard style.utf8.count <= 1200, Self.guidanceOnly(style,excludingPrices:(selling && asksPrice) || purchasePlan) else { return }
                found.append(DeviceSource(scope:scope,name:text(q,1) ?? "",kind:"skill",text:style))
            }
        }
        var templates = [(source:DeviceSource, terms:Set<String>)](), repeats = [DeviceSource]()
        for item in eligible {
            if found.count == 4 { break }
            let terms = Set(Self.lookupTerms(item.text))
            let similar = !reserved.contains(item) && terms.count >= 5 && templates.contains { other in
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
