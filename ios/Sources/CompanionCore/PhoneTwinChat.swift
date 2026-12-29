import Foundation
import SQLite3

public struct PhoneTwinEntry: Identifiable {
    public let id: Int64
    public let text: String
    public let prompt: String?
    public let answer: String?
    public let candidate: Bool
    public let approved: Bool
    public let canAnswer: Bool
    public let recalled: String?
}

public enum PhoneTwinContentError: Error { case sensitive }

private enum ChatError: Error { case storage, invalidMessage, missingQuestion }

public struct DeviceSource: Codable, Sendable, Hashable {
    public let format, scope, name, kind, text: String
    public init(scope: String, name: String, kind: String, text: String) {
        self.format = "startupbot-memory-v1"
        (self.scope, self.name, self.kind, self.text) = (scope, name, kind, text)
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
        (self.format, self.scope, self.sources) = (Self.version, scope, sources)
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

public struct PhoneTwinImportDraft: Codable {
    public var transcript = ""
    public var name = ""
    public var question = ""
    public var answer = ""
    public var selected = [[String]]()
    public init() {}
}

public actor PhoneTwinChatOpener {
    public static let shared = PhoneTwinChatOpener()

    public func open(path: String) throws -> sending PhoneTwinChat {
        try Task.checkCancellation()
        let store = try PhoneTwinChat(path: path)
        try Task.checkCancellation()
        return store
    }
}

public final class PhoneTwinChat {
    var db: OpaquePointer?
    private let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    public static let pageSize = 30

    public init(path: String) throws {
        guard sqlite3_open(path, &db) == SQLITE_OK else {
            sqlite3_close(db)
            throw ChatError.storage
        }
        do {
            for command in [
                "PRAGMA journal_mode=DELETE",
                "PRAGMA secure_delete=ON",
                "CREATE TABLE IF NOT EXISTS twin_profile(slot INTEGER PRIMARY KEY CHECK(slot=1),name TEXT NOT NULL,paused INTEGER NOT NULL)",
                "CREATE TABLE IF NOT EXISTS import_draft(slot INTEGER PRIMARY KEY CHECK(slot=1),payload TEXT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS import_lessons(source TEXT NOT NULL,name TEXT NOT NULL,question TEXT NOT NULL,answer TEXT NOT NULL,after_id INTEGER NOT NULL,PRIMARY KEY(source,question))",
                "CREATE INDEX IF NOT EXISTS import_questions ON import_lessons(question)",
                "CREATE TABLE IF NOT EXISTS chat(id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL, parent INTEGER, question TEXT, answer TEXT, approved INTEGER NOT NULL DEFAULT 0)",
                "CREATE TABLE IF NOT EXISTS draft(slot INTEGER PRIMARY KEY CHECK(slot=1),body TEXT NOT NULL,parent INTEGER)",
                "CREATE TRIGGER IF NOT EXISTS clear_sent_draft AFTER INSERT ON chat BEGIN DELETE FROM draft WHERE slot=1; END",
                "CREATE INDEX IF NOT EXISTS chat_questions ON chat(question) WHERE question IS NOT NULL",
                "CREATE INDEX IF NOT EXISTS chat_parent ON chat(parent) WHERE parent IS NOT NULL",
                "CREATE TRIGGER IF NOT EXISTS withdraw_source AFTER DELETE ON chat BEGIN UPDATE chat SET question=NULL,answer=NULL,approved=0 WHERE parent=OLD.id; END",
            ] + Self.memoryTables {
                guard sqlite3_exec(db, command, nil, nil, nil) == SQLITE_OK else { throw ChatError.storage }
            }
            sqlite3_progress_handler(db, 1000, { _ in Task.isCancelled ? 1 : 0 }, nil)
            defer { sqlite3_progress_handler(db, 0, nil, nil) }
            try indexLessonKeys()
            try indexDeviceTerms()
        } catch {
            sqlite3_close(db)
            db = nil
            throw error
        }
    }
    deinit { sqlite3_close(db) }

    // Display only. Exported names and provider context must not gain the first line of a private note.
    public func deviceSourceTitle(_ item: DeviceSourceInfo) throws -> String {
        guard item.kind == "text" || (item.kind == "skill" && (item.name.range(
            of: #"\p{N}{1,2}[:.]\p{N}{2}[:.]\p{N}{2}(?!.*\.\p{L}[\p{L}\p{N}]*$)"#, options: .regularExpression) != nil)) else { return item.name }
        return try statement("SELECT substr(t.body,1,512) FROM device_parts p JOIN device_text t ON t.docid=p.id WHERE p.source=? AND p.part=0") { q in
            sqlite3_bind_int64(q,1,item.id)
            guard try step(q), let body = text(q,0) else { return item.name }
            let first = body.trimmingCharacters(in:.whitespacesAndNewlines).prefix { !$0.isNewline }
            let title = first.split(whereSeparator: { $0.isWhitespace }).joined(separator:" ")
            guard !title.isEmpty else { return item.name }
            return title.count > 64 ? String(title.prefix(63)) + "…" : title
        }
    }

    func statement<T>(_ sql: String, _ work: (OpaquePointer) throws -> T) throws -> T {
        var raw: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &raw, nil) == SQLITE_OK, let raw else { throw ChatError.storage }
        defer { sqlite3_finalize(raw) }
        return try work(raw)
    }
    func bind(_ value: String?, to statement: OpaquePointer, at index: Int32) throws {
        if let value {
            guard sqlite3_bind_text(statement, index, value, -1, transient) == SQLITE_OK else { throw ChatError.storage }
        } else if sqlite3_bind_null(statement, index) != SQLITE_OK { throw ChatError.storage }
    }
    func text(_ statement: OpaquePointer, _ index: Int32) -> String? {
        sqlite3_column_text(statement, index).map { String(cString: $0) }
    }
    func step(_ statement: OpaquePointer) throws -> Bool {
        switch sqlite3_step(statement) {
        case SQLITE_ROW: return true
        case SQLITE_DONE: return false
        default: throw ChatError.storage
        }
    }
    static func lessonKey(_ value: String) -> String {
        let text = value.precomposedStringWithCanonicalMapping.lowercased()
            .split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        return String(text.reversed().drop(while: { "?.!？。！؟".contains($0) }).reversed())
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func indexLessonKeys() throws {
        func exec(_ sql: String) throws {
            guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else { throw ChatError.storage }
        }
        try exec("BEGIN IMMEDIATE")
        do {
            guard try statement("SELECT 1 FROM pragma_user_version WHERE user_version=0", { try step($0) }) else {
                try exec("COMMIT")
                return
            }
            for table in ["chat","import_lessons"] {
                let indexed = try statement("SELECT 1 FROM pragma_table_info('\(table)') WHERE name='lesson_key'") { try step($0) }
                if !indexed { try exec("ALTER TABLE \(table) ADD COLUMN lesson_key TEXT") }
                try statement("SELECT rowid,question FROM \(table) WHERE question IS NOT NULL") { rows in
                    try statement("UPDATE \(table) SET lesson_key=? WHERE rowid=?") { update in
                        while try step(rows) {
                            try bind(Self.lessonKey(text(rows,1) ?? ""), to:update, at:1)
                            sqlite3_bind_int64(update,2,sqlite3_column_int64(rows,0))
                            _ = try step(update)
                            sqlite3_reset(update)
                        }
                    }
                }
                try exec("CREATE INDEX IF NOT EXISTS \(table)_lesson_key ON \(table)(lesson_key) WHERE lesson_key IS NOT NULL")
            }
            try exec("CREATE TRIGGER IF NOT EXISTS withdraw_lesson_key AFTER UPDATE OF question ON chat WHEN NEW.question IS NULL BEGIN UPDATE chat SET lesson_key=NULL WHERE id=NEW.id; END")
            try exec("PRAGMA user_version=1")
            try exec("COMMIT")
        } catch { try? exec("ROLLBACK"); throw error }
    }

    private static func question(_ text: String) -> Bool { text.hasSuffix("?") || text.hasSuffix("？") || text.hasSuffix("؟") }
    private static func inlineLesson(_ body: String) -> (String, String)? {
        let lines = body.components(separatedBy: "\n")
        guard lines.count == 2 else { return nil }
        for (q, a) in [("Q:", "A:"), ("Hỏi:", "Đáp:")] where lines[0].hasPrefix(q) && lines[1].hasPrefix(a) {
            let question = lines[0].dropFirst(q.count).trimmingCharacters(in: .whitespaces)
            let answer = lines[1].dropFirst(a.count).trimmingCharacters(in: .whitespaces)
            if !question.isEmpty && !answer.isEmpty { return (question, answer) }
        }
        return nil
    }

    @discardableResult private func checkChatContent(_ body: String, parent: Int64?) throws -> String? {
        var question: String?
        var content = body
        if let parent {
            try statement("SELECT body FROM chat WHERE id=?") { query in
                sqlite3_bind_int64(query, 1, parent)
                if try step(query), let prompt = text(query, 0) { question = prompt; content = prompt + "\nA: " + body }
            }
        }
        if PhoneTwinSensitive.blocks(content) {
            try statement("DELETE FROM draft") { _ = try step($0) }
            throw PhoneTwinContentError.sensitive
        }
        return question
    }

    @discardableResult public func send(_ text: String, replyingTo: Int64? = nil) throws -> Int64 {
        guard !(try profile().paused) else { throw ChatError.invalidMessage }
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let prompt = try checkChatContent(body, parent: replyingTo)
        guard !body.isEmpty, body.utf16.count <= 2000, !body.utf8.contains(0) else { throw ChatError.invalidMessage }
        if let parent = replyingTo {
            try statement("""
                INSERT INTO chat(body,parent,question,answer,lesson_key)
                SELECT ?,id,body,?,? FROM chat WHERE id=? AND parent IS NULL AND question IS NULL
                AND substr(body,-1) IN ('?','？','؟')
                """) { query in
                try bind(body, to: query, at: 1)
                try bind(body, to: query, at: 2)
                try bind(prompt.map(Self.lessonKey), to: query, at: 3)
                sqlite3_bind_int64(query, 4, parent)
                _ = try step(query)
                guard sqlite3_changes(db) == 1 else { throw ChatError.missingQuestion }
            }
        } else {
            let lesson = Self.inlineLesson(body)
            try statement("INSERT INTO chat(body,question,answer,lesson_key) VALUES(?,?,?,?)") { query in
                try bind(body, to: query, at: 1)
                try bind(lesson?.0, to: query, at: 2)
                try bind(lesson?.1, to: query, at: 3)
                try bind(lesson.map { Self.lessonKey($0.0) }, to: query, at: 4)
                _ = try step(query)
            }
        }
        return sqlite3_last_insert_rowid(db)
    }

    public func saveDraft(_ body: String, parent: Int64?) throws {
        try checkChatContent(body, parent: parent)
        guard body.utf16.count <= 2000, !body.utf8.contains(0) else { throw ChatError.invalidMessage }
        try statement("INSERT OR REPLACE INTO draft(slot,body,parent) VALUES(1,?,?)") { query in
            try bind(body, to: query, at: 1)
            if let parent { sqlite3_bind_int64(query, 2, parent) }
            _ = try step(query)
        }
    }

    public func draft() throws -> (body: String, parent: Int64?, prompt: String?) {
        let saved: (String, Int64?, String?) = try statement("SELECT d.body,d.parent,c.body FROM draft d LEFT JOIN chat c ON c.id=d.parent WHERE d.slot=1") { query in
            guard try step(query) else { return ("", nil, nil) }
            return (text(query, 0) ?? "", sqlite3_column_type(query, 1) == SQLITE_NULL ? nil : sqlite3_column_int64(query, 1), text(query, 2))
        }
        if PhoneTwinSensitive.blocks((saved.2.map { $0 + "\nA: " } ?? "") + saved.0) {
            try statement("DELETE FROM draft") { _ = try step($0) }
            return ("", nil, nil)
        }
        return saved
    }

    public func approve(_ id: Int64, enabled: Bool) throws {
        if enabled, try profile().paused { throw ChatError.invalidMessage }
        if enabled {
            try statement("SELECT question,answer FROM chat WHERE id=?") { query in
                sqlite3_bind_int64(query, 1, id)
                if try step(query), PhoneTwinSensitive.blocks((text(query, 0) ?? "") + "\nA: " + (text(query, 1) ?? "")) { throw PhoneTwinContentError.sensitive }
            }
        }
        try statement("UPDATE chat SET approved=? WHERE id=? AND question IS NOT NULL") { query in
            sqlite3_bind_int(query, 1, enabled ? 1 : 0)
            sqlite3_bind_int64(query, 2, id)
            _ = try step(query)
        }
    }

    public func remove(_ id: Int64) throws {
        try statement("DELETE FROM chat WHERE id=?") { query in
            sqlite3_bind_int64(query, 1, id)
            _ = try step(query)
        }
    }

    public func profile() throws -> (name: String, paused: Bool) {
        try statement("SELECT name,paused FROM twin_profile WHERE slot=1") { query in
            guard try step(query) else { return ("", false) }
            return (text(query, 0) ?? "", sqlite3_column_int(query, 1) != 0)
        }
    }

    public func saveProfile(name: String, paused: Bool) throws {
        if PhoneTwinSensitive.blocks(name) { throw PhoneTwinContentError.sensitive }
        guard name.utf16.count <= 100, !name.utf8.contains(0) else { throw ChatError.invalidMessage }
        try statement("INSERT OR REPLACE INTO twin_profile VALUES(1,?,?)") { query in
            try bind(name.trimmingCharacters(in: .whitespacesAndNewlines), to: query, at: 1)
            sqlite3_bind_int(query, 2, paused ? 1 : 0)
            _ = try step(query)
        }
    }

    public func deleteTwin() throws {
        let sql = "BEGIN IMMEDIATE; DELETE FROM import_lessons; DELETE FROM import_draft; DELETE FROM chat; DELETE FROM draft; DELETE FROM twin_profile; DELETE FROM device_sources WHERE scope='twin'; COMMIT;"
        guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else {
            sqlite3_exec(db, "ROLLBACK", nil, nil, nil)
            throw ChatError.storage
        }
    }

    public func editAnswer(_ id: Int64, answer: String) throws {
        let value = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !(try profile().paused), !value.isEmpty, value.utf16.count <= 2000, !value.utf8.contains(0) else { throw ChatError.invalidMessage }
        let question = try statement("SELECT question FROM chat WHERE id=?") { query -> String in
            sqlite3_bind_int64(query, 1, id)
            return try step(query) ? text(query, 0) ?? "" : ""
        }
        if PhoneTwinSensitive.blocks(question + "\nA: " + value) { throw PhoneTwinContentError.sensitive }
        try statement("UPDATE chat SET answer=?1,body=CASE WHEN parent IS NULL THEN 'Q: '||question||char(10)||'A: '||?1 ELSE ?1 END,approved=0 WHERE id=?2 AND question IS NOT NULL") { query in
            try bind(value, to: query, at: 1)
            sqlite3_bind_int64(query, 2, id)
            _ = try step(query)
            guard sqlite3_changes(db) == 1 else { throw ChatError.missingQuestion }
        }
    }

    public func exportLessons() throws -> Data {
        let current = try profile()
        guard !current.paused else { throw ChatError.invalidMessage }
        if PhoneTwinSensitive.blocks(current.name) { throw PhoneTwinContentError.sensitive }
        let pairs = try statement("""
            SELECT question,answer FROM (SELECT question,answer,approved,lesson_key FROM chat WHERE question IS NOT NULL
            UNION ALL SELECT question,answer,1,lesson_key FROM import_lessons) WHERE lesson_key <> '' GROUP BY lesson_key HAVING COUNT(*)=1 AND MAX(approved)=1 ORDER BY question
            """) { query in
                var pairs = [[String:String]]()
                while try step(query) {
                    let question = text(query,0) ?? "", answer = text(query,1) ?? ""
                    if !PhoneTwinSensitive.blocks(question + "\nA: " + answer) { pairs.append(["question": question, "answer": answer]) }
                }
                return pairs
            }
        return try JSONSerialization.data(withJSONObject: ["version": 1, "name": current.name, "lessons": pairs], options: [.prettyPrinted, .sortedKeys])
    }

    public func importDraft() throws -> PhoneTwinImportDraft {
        let draft = try statement("SELECT payload FROM import_draft WHERE slot=1") { query in
            guard try step(query), let payload = text(query, 0) else { return PhoneTwinImportDraft() }
            return try JSONDecoder().decode(PhoneTwinImportDraft.self, from: Data(payload.utf8))
        }
        if blockedImport(draft) {
            try saveImportDraft(PhoneTwinImportDraft())
            return PhoneTwinImportDraft()
        }
        return draft
    }

    private func blockedImport(_ draft: PhoneTwinImportDraft) -> Bool {
         [draft.name, draft.transcript, draft.question + "\nA: " + draft.answer].contains(where: PhoneTwinSensitive.blocks)
            || draft.selected.contains { PhoneTwinSensitive.blocks($0.joined(separator: "\nA: ")) }
    }

    public func saveImportDraft(_ draft: PhoneTwinImportDraft) throws {
        let blocked = blockedImport(draft)
        if blocked || draft.transcript.isEmpty {
            try statement("DELETE FROM import_draft") { _ = try step($0) }
            if blocked { throw PhoneTwinContentError.sensitive }
            return
        }
        guard draft.transcript.utf8.count <= 65536, draft.selected.count <= 128 else { throw ChatError.invalidMessage }
        let payload = String(decoding: try JSONEncoder().encode(draft), as: UTF8.self)
        try statement("INSERT OR REPLACE INTO import_draft VALUES(1,?)") { query in
            try bind(payload, to: query, at: 1)
            _ = try step(query)
        }
    }

    public func importLessons(name: String, pairs: [(String,String)]) throws {
        guard !(try profile().paused), !name.isEmpty, name.utf16.count <= 200, !name.utf8.contains(0), !pairs.isEmpty, pairs.count <= 128 else { throw ChatError.invalidMessage }
        if PhoneTwinSensitive.blocks(name) || pairs.contains(where: { PhoneTwinSensitive.blocks($0.0 + "\nA: " + $0.1) }) {
            try statement("DELETE FROM import_draft") { _ = try step($0) }
            throw PhoneTwinContentError.sensitive
        }
        let source = UUID().uuidString
        guard sqlite3_exec(db, "BEGIN IMMEDIATE", nil, nil, nil) == SQLITE_OK else { throw ChatError.storage }
        do {
            for (question, answer) in pairs {
                guard [question,answer].allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && $0.utf16.count <= 2000 && !$0.utf8.contains(0) }) else { throw ChatError.invalidMessage }
                try statement("INSERT INTO import_lessons(source,name,question,answer,after_id,lesson_key) SELECT ?,?,?,?,COALESCE(MAX(id),0),? FROM chat") { query in
                    for (i, value) in [source,name,question,answer,Self.lessonKey(question)].enumerated() { try bind(value, to: query, at: Int32(i+1)) }
                    _ = try step(query)
                }
            }
            try statement("DELETE FROM import_draft") { _ = try step($0) }
            guard sqlite3_exec(db, "COMMIT", nil, nil, nil) == SQLITE_OK else { throw ChatError.storage }
        } catch { sqlite3_exec(db, "ROLLBACK", nil, nil, nil); throw error }
    }

    public func importedSources() throws -> [(id: String, name: String)] {
        try statement("SELECT source,name FROM import_lessons GROUP BY source ORDER BY MAX(rowid) DESC") { query in
            var result = [(String,String)]()
            while try step(query) { result.append((text(query,0) ?? "",text(query,1) ?? "")) }
            return result
        }
    }

    public func importedExcerpts(_ source: String) throws -> [(String,String)] {
        try statement("SELECT question,answer FROM import_lessons WHERE source=? ORDER BY rowid") { query in
            try bind(source, to: query, at: 1)
            var pairs = [(String,String)]()
            while try step(query) {
                let question = text(query, 0) ?? "", answer = text(query, 1) ?? ""
                if !PhoneTwinSensitive.blocks(question + "\nA: " + answer) { pairs.append((question, answer)) }
            }
            return pairs
        }
    }

    public func withdrawImport(_ source: String) throws {
        try statement("DELETE FROM import_lessons WHERE source=?") { query in
            try bind(source, to: query, at: 1)
            _ = try step(query)
        }
    }

    public func approvedAnswer(_ question: String) throws -> String? {
        guard question.utf16.count <= 1000, !PhoneTwinSensitive.blocks(question), try !profile().paused else { return nil }
        return try recall(question, before: .max)
    }

    private func recall(_ question: String, before id: Int64) throws -> String? {
        let key = Self.lessonKey(question)
        guard !key.isEmpty else { return nil }
        return try statement("SELECT id,answer,approved FROM chat WHERE lesson_key=?1 UNION ALL SELECT after_id,answer,1 FROM import_lessons WHERE lesson_key=?1 LIMIT 2") { query in
            try bind(key, to: query, at: 1)
            guard try step(query), sqlite3_column_int64(query, 0) < id, sqlite3_column_int(query, 2) == 1 else { return nil }
            let answer = text(query, 1)
            if PhoneTwinSensitive.blocks(question + "\nA: " + (answer ?? "")) { return nil }
            return try step(query) ? nil : answer
        }
    }

    public func page(before: Int64? = nil) throws -> (entries: [PhoneTwinEntry], hasOlder: Bool) {
        let canRecall = try !profile().paused
        return try statement("""
            SELECT m.id,m.body,m.parent,p.body,m.question IS NOT NULL,m.approved,m.answer
            FROM chat m LEFT JOIN chat p ON p.id=m.parent WHERE m.id < ? ORDER BY m.id DESC LIMIT ?
            """) { query in
            sqlite3_bind_int64(query, 1, before ?? Int64.max)
            sqlite3_bind_int(query, 2, Int32(Self.pageSize + 1))
            var entries = [PhoneTwinEntry]()
            while try step(query) {
                if entries.count == Self.pageSize { return (entries.reversed(), true) }
                let id = sqlite3_column_int64(query, 0), body = text(query, 1) ?? ""
                let prompt = text(query, 3)
                if PhoneTwinSensitive.blocks((prompt.map { $0 + "\nA: " } ?? "") + body) {
                    entries.append(PhoneTwinEntry(id: id, text: "••••", prompt: nil, answer: nil, candidate: false,
                        approved: false, canAnswer: false, recalled: nil))
                    continue
                }
                let candidate = sqlite3_column_int(query, 4) != 0
                let root = sqlite3_column_type(query, 2) == SQLITE_NULL
                entries.append(PhoneTwinEntry(id: id, text: body, prompt: prompt, answer: text(query, 6), candidate: candidate,
                    approved: sqlite3_column_int(query, 5) != 0, canAnswer: root && !candidate && Self.question(body),
                    recalled: canRecall && root && !candidate ? try recall(body, before: id) : nil))
            }
            return (entries.reversed(), false)
        }
    }
}
