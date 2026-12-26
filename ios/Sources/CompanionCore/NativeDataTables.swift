// Modified for StartupBot.
import Foundation

public extension Connection {
    var mayReadNativeData: Bool { serverEnvironmentId == nil && mayReadAppsDashboard }
}

public struct NativeDataScope: Hashable, Sendable {
    public let connectionID: String
    public let revision: UUID
    public let streamEpoch: UInt64
    public let botID: String
    public init(connectionID: String, revision: UUID, streamEpoch: UInt64, botID: String) {
        self.connectionID = connectionID; self.revision = revision; self.streamEpoch = streamEpoch; self.botID = botID
    }
}

private func dataMatches(_ value: String, _ expression: String) -> Bool {
    value.range(of: expression, options: .regularExpression) == (value.startIndex..<value.endIndex)
}

public enum NativeDataPolicy {
    public static let maximumBytes = 128 * 1024
    public static func botID(_ value: String) -> Bool { dataMatches(value, "\\A[A-Za-z0-9_-]+\\z") && value.utf8.count <= 128 }
    public static func tableRef(_ value: String) -> Bool { dataMatches(value, "\\A[A-Za-z0-9_-]{43}\\z") }
    public static func name(_ value: String) -> Bool { dataMatches(value, "\\A[\\p{L}\\p{N}_][\\p{L}\\p{M}\\p{N}_ -]{0,79}\\z") }
    static func cell(_ value: String) -> Bool {
        value.unicodeScalars.count <= 96 && value.range(of: "[\\p{Cc}\\p{Cf}\\p{Cs}]", options: .regularExpression) == nil
    }
}

public enum NativeDataColumnType: String, Decodable, Hashable, Sendable { case text, integer, decimal, number, boolean, date, datetime }
public struct NativeDataColumn: Decodable, Hashable, Sendable {
    public let name: String
    public let type: NativeDataColumnType
}
public struct NativeDataTable: Decodable, Hashable, Identifiable, Sendable {
    public let ref: String
    public let name: String
    public let columns: [NativeDataColumn]
    public let partialColumns: Bool
    public var id: String { ref }
    public var valid: Bool {
        NativeDataPolicy.tableRef(ref) && NativeDataPolicy.name(name) && (1...12).contains(columns.count) &&
            columns.allSatisfy { NativeDataPolicy.name($0.name) } && Set(columns.map(\.name)).count == columns.count
    }
}
public struct NativeDataSummary: Decodable, Sendable {
    public let botId: String
    public let tables: [NativeDataTable]
    public let limited: Bool
    public func valid(botID: String) -> Bool {
        botId == botID && tables.count <= 64 && tables.allSatisfy(\.valid) &&
            Set(tables.map(\.ref)).count == tables.count && Set(tables.map(\.name)).count == tables.count
    }
}
public struct NativeDataCell: Decodable, Hashable, Sendable {
    public let text: String?
    public let omitted: Bool
    private enum CodingKeys: String, CodingKey { case text, omitted }
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        guard values.contains(.text) else { throw DecodingError.keyNotFound(CodingKeys.text, .init(codingPath: decoder.codingPath, debugDescription: "Missing cell value")) }
        text = try values.decodeIfPresent(String.self, forKey: .text)
        omitted = try values.decode(Bool.self, forKey: .omitted)
    }
    var valid: Bool { omitted ? text == nil : (text.map(NativeDataPolicy.cell) ?? true) }
}
public struct NativeDataPreview: Decodable, Sendable {
    public let botId: String
    public let table: NativeDataTable
    public let rows: [[NativeDataCell]]
    public let moreRows: Bool
    public func valid(botID: String, selected: NativeDataTable) -> Bool {
        botId == botID && table == selected && selected.valid && rows.count <= 20 &&
            rows.allSatisfy { row in row.count == table.columns.count && row.allSatisfy(\.valid) }
    }
}
