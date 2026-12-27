import Foundation
import SQLite3
import CryptoKit

public struct DeviceSource: Codable, Sendable, Equatable {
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

public enum DeviceMemoryError: Error { case invalid, full, duplicate, storage }

extension PhoneTwinChat {
    public static let localAllowance = 2_000_000_000
    public static let maxSource = 524288
    static let memoryTables = [
        "CREATE TABLE IF NOT EXISTS device_sources(id INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT,name TEXT,kind TEXT,size INTEGER,hash TEXT,UNIQUE(scope,kind,hash))",
        "CREATE TABLE IF NOT EXISTS device_parts(id INTEGER PRIMARY KEY,source INTEGER,part INTEGER,UNIQUE(source,part))",
        "CREATE VIRTUAL TABLE IF NOT EXISTS device_text USING fts4(body,tokenize=unicode61)",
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

    public func saveDeviceSource(_ input: DeviceSource, scope: String) throws {
        guard input.format == "startupbot-memory-v1", input.scope == scope,
              ["twin","personal","ken"].contains(scope), ["skill","document","text"].contains(input.kind),
              !input.name.isEmpty, input.name.utf16.count <= 180, input.name.rangeOfCharacter(from: CharacterSet(charactersIn:"/\\").union(.controlCharacters)) == nil,
              !input.text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty, !input.text.utf8.contains(0),
              input.text.utf8.count <= Self.maxSource else { throw DeviceMemoryError.invalid }
        if scope == "twin", try profile().paused { throw DeviceMemoryError.invalid }
        if PhoneTwinSensitive.blocks(input.name) || PhoneTwinSensitive.blocks(input.text) { throw PhoneTwinContentError.sensitive }
        let hash = Data(SHA256.hash(data:Data(input.text.utf8))).base64EncodedString()
        guard sqlite3_exec(db,"BEGIN IMMEDIATE",nil,nil,nil) == SQLITE_OK else { throw DeviceMemoryError.storage }
        do {
            guard try deviceUsage()+input.text.utf8.count <= Self.localAllowance else { throw DeviceMemoryError.full }
            try statement("INSERT OR IGNORE INTO device_sources(scope,name,kind,size,hash) VALUES(?,?,?,?,?)") { q in
                try bind(scope,to:q,at:1)
                try bind(input.name,to:q,at:2)
                try bind(input.kind,to:q,at:3)
                sqlite3_bind_int64(q,4,Int64(input.text.utf8.count))
                try bind(hash,to:q,at:5)
                _ = try step(q)
                if sqlite3_changes(db) == 0 { throw DeviceMemoryError.duplicate }
            }
            let source = sqlite3_last_insert_rowid(db)
            var part: Int64 = 0
            var chunk = ""
            func append() throws {
                try statement("INSERT INTO device_parts(source,part) VALUES(?,?)") { q in
                    sqlite3_bind_int64(q,1,source)
                    sqlite3_bind_int64(q,2,part)
                    _ = try step(q)
                }
                try statement("INSERT INTO device_text(docid,body) VALUES(?,?)") { q in
                    sqlite3_bind_int64(q,1,sqlite3_last_insert_rowid(db))
                    try bind(chunk,to:q,at:2)
                    _ = try step(q)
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
            guard sqlite3_exec(db,"COMMIT",nil,nil,nil) == SQLITE_OK else { throw DeviceMemoryError.storage }
        } catch { sqlite3_exec(db,"ROLLBACK",nil,nil,nil); throw error }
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

    public func references(for question: String, scope: String, drafting: Bool = false) throws -> [DeviceSource] {
        if scope == "twin", try profile().paused { return [] }
        let words = question.prefix(2048).split { !$0.isLetter && !$0.isNumber }.filter { $0.count>1 }
            .sorted { $0.count>$1.count }.prefix(12).map { "\""+String($0.prefix(48))+"\"" }
        let query = "SELECT s.scope,s.name,s.kind,t.body FROM device_sources s JOIN device_parts p ON s.id=p.source JOIN device_text t ON p.id=t.docid WHERE s.scope IN (?,?) AND "
        var found = [DeviceSource]()
        func collect(_ condition: String, _ match: String? = nil) throws {
            try statement(query+condition) { q in
                try bind(scope,to:q,at:1)
                try bind(scope=="ken" ? "personal" : scope,to:q,at:2)
                if let match { try bind(match,to:q,at:3) }
                while found.count<4, try step(q) {
                    let row=DeviceSource(scope:text(q,0) ?? "",name:text(q,1) ?? "",kind:text(q,2) ?? "",text:text(q,3) ?? "")
                    if !found.contains(row) && !PhoneTwinSensitive.blocks(row.text) { found.append(row) }
                }
            }
        }
        let guidance = scope != "twin" || drafting
        if guidance { try collect("p.part=0 AND s.kind='skill' ORDER BY s.id DESC LIMIT 1") }
        if words.count > 1 { try collect("device_text MATCH ? ORDER BY t.docid DESC LIMIT 4",words.joined(separator:" AND ")) }
        for word in words where found.count < 4 {
            try collect("device_text MATCH ? ORDER BY t.docid DESC LIMIT 4",word)
        }
        if guidance { try collect("p.part=0 AND s.kind IN ('skill','text') ORDER BY s.id DESC LIMIT 4") }
        return found
    }
}
