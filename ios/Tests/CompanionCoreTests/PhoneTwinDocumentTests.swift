import XCTest
import ZIPFoundation
@testable import CompanionCore

final class PhoneTwinDocumentTests: XCTestCase {
    private func docx(_ xml: String, relationships: String = "<Relationships/>") throws -> Data {
        let archive = try Archive(data: Data(), accessMode: .create)
        for (name, value) in [("[Content_Types].xml", "<Types/>"), ("word/document.xml", xml), ("_rels/.rels", relationships)] {
            let bytes = Data(value.utf8)
            try archive.addEntry(with: name, type: .file, uncompressedSize: Int64(bytes.count), compressionMethod: .deflate) { offset, size in
                bytes.subdata(in: Int(offset)..<min(bytes.count, Int(offset) + size))
            }
        }
        return try XCTUnwrap(archive.data)
    }

    func testBodyOnlyAndRejectsExternalReferencesAndExpansion() throws {
        let body = """
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
        <w:p><w:r><w:t>Hỏi: </w:t><w:t>A &amp; B?</w:t></w:r></w:p>
        <w:p><w:r><w:t>Đáp: Thứ hai</w:t></w:r></w:p></w:body></w:document>
        """
        XCTAssertEqual(try PhoneTwinDocument.read(docx(body), extension: "docx"), "Hỏi: A & B?\nĐáp: Thứ hai")
        let external = #"<Relationships><Relationship TargetMode="External" Target="https://example.invalid"/></Relationships>"#
        XCTAssertThrowsError(try PhoneTwinDocument.read(docx(body, relationships: external), extension: "docx"))
        XCTAssertThrowsError(try PhoneTwinDocument.read(docx("<!DOCTYPE document>" + body), extension: "docx"))
        XCTAssertThrowsError(try PhoneTwinDocument.read(docx(body + String(repeating: " ", count: 1_048_576)), extension: "docx"))
    }

    func testRejectsPdfFiles() {
        XCTAssertThrowsError(try PhoneTwinDocument.read(Data("%PDF-1.7".utf8), extension: "pdf"))
    }
}
