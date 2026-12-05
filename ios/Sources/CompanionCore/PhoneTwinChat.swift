import Foundation
import SQLite3

public struct PhoneTwinEntry: Identifiable {
    public let id: Int64
    public let text: String
    public let prompt: String?
    public let candidate: Bool
    public let approved: Bool
    public let canAnswer: Bool
    public let recalled: String?
}

public enum PhoneTwinContentError: Error { case sensitive }

private enum ChatError: Error { case storage, invalidMessage, missingQuestion }

public final class PhoneTwinChat {
    private var db: OpaquePointer?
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
                "CREATE TABLE IF NOT EXISTS chat(id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL, parent INTEGER, question TEXT, answer TEXT, approved INTEGER NOT NULL DEFAULT 0)",
                "CREATE TABLE IF NOT EXISTS draft(slot INTEGER PRIMARY KEY CHECK(slot=1),body TEXT NOT NULL,parent INTEGER)",
                "CREATE TRIGGER IF NOT EXISTS clear_sent_draft AFTER INSERT ON chat BEGIN DELETE FROM draft WHERE slot=1; END",
                "CREATE INDEX IF NOT EXISTS chat_questions ON chat(question) WHERE question IS NOT NULL",
                "CREATE INDEX IF NOT EXISTS chat_parent ON chat(parent) WHERE parent IS NOT NULL",
                "CREATE TRIGGER IF NOT EXISTS withdraw_source AFTER DELETE ON chat BEGIN UPDATE chat SET question=NULL,answer=NULL,approved=0 WHERE parent=OLD.id; END",
            ] {
                guard sqlite3_exec(db, command, nil, nil, nil) == SQLITE_OK else { throw ChatError.storage }
            }
        } catch {
            sqlite3_close(db)
            db = nil
            throw error
        }
    }
    deinit { sqlite3_close(db) }

    private func statement<T>(_ sql: String, _ work: (OpaquePointer) throws -> T) throws -> T {
        var raw: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &raw, nil) == SQLITE_OK, let raw else { throw ChatError.storage }
        defer { sqlite3_finalize(raw) }
        return try work(raw)
    }
    private func bind(_ value: String?, to statement: OpaquePointer, at index: Int32) throws {
        if let value {
            guard sqlite3_bind_text(statement, index, value, -1, transient) == SQLITE_OK else { throw ChatError.storage }
        } else if sqlite3_bind_null(statement, index) != SQLITE_OK { throw ChatError.storage }
    }
    private func text(_ statement: OpaquePointer, _ index: Int32) -> String? {
        sqlite3_column_text(statement, index).map { String(cString: $0) }
    }
    private func step(_ statement: OpaquePointer) throws -> Bool {
        switch sqlite3_step(statement) {
        case SQLITE_ROW: return true
        case SQLITE_DONE: return false
        default: throw ChatError.storage
        }
    }
    private static func question(_ text: String) -> Bool { text.hasSuffix("?") || text.hasSuffix("？") }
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

    private func checkChatContent(_ body: String, parent: Int64?) throws {
        var content = body
        if let parent {
            try statement("SELECT body FROM chat WHERE id=?") { query in
                sqlite3_bind_int64(query, 1, parent)
                if try step(query), let prompt = text(query, 0) { content = prompt + "\nA: " + body }
            }
        }
        if PhoneTwinSensitive.blocks(content) {
            try statement("DELETE FROM draft") { _ = try step($0) }
            throw PhoneTwinContentError.sensitive
        }
    }

    @discardableResult public func send(_ text: String, replyingTo: Int64? = nil) throws -> Int64 {
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        try checkChatContent(body, parent: replyingTo)
        guard !body.isEmpty, body.utf16.count <= 2000, !body.utf8.contains(0) else { throw ChatError.invalidMessage }
        if let parent = replyingTo {
            try statement("""
                INSERT INTO chat(body,parent,question,answer)
                SELECT ?,id,body,? FROM chat WHERE id=? AND parent IS NULL AND question IS NULL
                AND substr(body,-1) IN ('?','？')
                """) { query in
                try bind(body, to: query, at: 1)
                try bind(body, to: query, at: 2)
                sqlite3_bind_int64(query, 3, parent)
                _ = try step(query)
                guard sqlite3_changes(db) == 1 else { throw ChatError.missingQuestion }
            }
        } else {
            let lesson = Self.inlineLesson(body)
            try statement("INSERT INTO chat(body,question,answer) VALUES(?,?,?)") { query in
                try bind(body, to: query, at: 1)
                try bind(lesson?.0, to: query, at: 2)
                try bind(lesson?.1, to: query, at: 3)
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

    private func recall(_ question: String, before id: Int64) throws -> String? {
        try statement("SELECT id,answer,approved FROM chat WHERE question=? LIMIT 2") { query in
            try bind(question, to: query, at: 1)
            guard try step(query), sqlite3_column_int64(query, 0) < id, sqlite3_column_int(query, 2) == 1 else { return nil }
            let answer = text(query, 1)
            if PhoneTwinSensitive.blocks(question + "\nA: " + (answer ?? "")) { return nil }
            return try step(query) ? nil : answer
        }
    }

    public func page(before: Int64? = nil) throws -> (entries: [PhoneTwinEntry], hasOlder: Bool) {
        try statement("""
            SELECT m.id,m.body,m.parent,p.body,m.question IS NOT NULL,m.approved
            FROM chat m LEFT JOIN chat p ON p.id=m.parent WHERE m.id < ? ORDER BY m.id DESC LIMIT ?
            """) { query in
            sqlite3_bind_int64(query, 1, before ?? Int64.max)
            sqlite3_bind_int(query, 2, Int32(Self.pageSize + 1))
            var entries = [PhoneTwinEntry]()
            while try step(query) {
                if entries.count == Self.pageSize { return (entries.reversed(), true) }
                let id = sqlite3_column_int64(query, 0), body = text(query, 1) ?? ""
                let candidate = sqlite3_column_int(query, 4) != 0
                let root = sqlite3_column_type(query, 2) == SQLITE_NULL
                entries.append(PhoneTwinEntry(id: id, text: body, prompt: text(query, 3), candidate: candidate,
                    approved: sqlite3_column_int(query, 5) != 0, canAnswer: root && !candidate && Self.question(body),
                    recalled: root && !candidate ? try recall(body, before: id) : nil))
            }
            return (entries.reversed(), false)
        }
    }
}
