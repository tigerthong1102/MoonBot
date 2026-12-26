// Modified for StartupBot.
import Foundation
import XCTest
@testable import CompanionCore

private final class NativeDataStub: URLProtocol {
    static var body = Data()
    static var requests: [URLRequest] = []
    static var bodies: [Data?] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.requests.append(request)
        Self.bodies.append(Self.requestBody(request))
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
    private static func requestBody(_ request: URLRequest) -> Data? {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open(); defer { stream.close() }
        var data = Data(), buffer = [UInt8](repeating: 0, count: 1024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            data.append(contentsOf: buffer.prefix(count))
        }
        return data
    }
}
final class NativeDataTablesTests: XCTestCase {
    let ref = String(repeating: "a", count: 43)
    var tableJSON: String { """
        {"ref":"\(ref)","name":"Báo cáo","columns":[{"name":"total","type":"decimal"}],"partialColumns":false}
        """ }
    func testExactScopedWireAndNoOtherRoutes() async throws {
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [NativeDataStub.self]
        let transport = URLSession(configuration: config); defer { transport.invalidateAndCancel() }
        NativeDataStub.requests = []; NativeDataStub.bodies = []
        let connection = Connection(name: "Fixture", host: "127.0.0.1", port: 8810, companionDeviceId: "fixture-device").forNewPairing()
        let client = CompanionClient(connection: connection, token: "paired-token", session: transport)
        NativeDataStub.body = Data("{\"botId\":\"bot-a\",\"tables\":[\(tableJSON)],\"limited\":false}".utf8)
        let summary = try await client.nativeDataSummary(botID: "bot-a")
        let selected = try XCTUnwrap(summary.tables.first)
        XCTAssertEqual(selected.name, "Báo cáo")
        NativeDataStub.body = Data("{\"botId\":\"bot-a\",\"table\":\(tableJSON),\"rows\":[[{\"text\":\"9007199254740993.001\",\"omitted\":false}]],\"moreRows\":false}".utf8)
        let preview = try await client.nativeDataPreview(botID: "bot-a", selected: selected)
        XCTAssertEqual(preview.rows.first?.first?.text, "9007199254740993.001")
        XCTAssertEqual(NativeDataStub.requests.map(\.httpMethod), ["GET", "POST"])
        XCTAssertEqual(NativeDataStub.requests.map { $0.url?.path }, ["/api/bots/bot-a/data-summary", "/api/bots/bot-a/data-preview"])
        for request in NativeDataStub.requests {
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer paired-token")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Cache-Control"), "no-store")
        }
        let body = try XCTUnwrap(NativeDataStub.bodies.last ?? nil)
        XCTAssertEqual(try JSONSerialization.jsonObject(with: body) as? [String:String], ["ref":ref])
        var hosted = connection; hosted.serverEnvironmentId = "cloud:workspace"; hosted.serverScopes = ["admin"]
        XCTAssertFalse(hosted.mayReadNativeData)
        do { _ = try await CompanionClient(connection: hosted, token: "paired-token", session: transport).nativeDataSummary(botID:"bot-a"); XCTFail("Hosted accepted") } catch {}
        do { _ = try await client.nativeDataSummary(botID:"../bot-b"); XCTFail("Invalid bot accepted") } catch {}
        XCTAssertEqual(NativeDataStub.requests.count, 2)
    }
    func testInvalidMetadataWrongBotAndIncorrectCells() throws {
        let wrong = try JSONDecoder().decode(NativeDataSummary.self, from: Data("{\"botId\":\"bot-b\",\"tables\":[\(tableJSON)],\"limited\":false}".utf8))
        XCTAssertFalse(wrong.valid(botID:"bot-a"))
        let selected = try JSONDecoder().decode(NativeDataTable.self, from: Data(tableJSON.utf8))
        XCTAssertTrue(selected.valid)
        let bad = try JSONDecoder().decode(NativeDataPreview.self, from: Data("{\"botId\":\"bot-a\",\"table\":\(tableJSON),\"rows\":[[{\"text\":\"secret\",\"omitted\":true}]],\"moreRows\":false}".utf8))
        XCTAssertFalse(bad.valid(botID:"bot-a", selected:selected))
        XCTAssertFalse(NativeDataPolicy.name("table/path"))
        XCTAssertFalse(NativeDataPolicy.tableRef(ref + "\n"))
        XCTAssertTrue(NativeDataPolicy.name("Báo cáo"))
    }
}
