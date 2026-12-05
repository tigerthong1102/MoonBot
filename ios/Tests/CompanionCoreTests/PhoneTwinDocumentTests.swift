import XCTest
import ZIPFoundation
import CoreGraphics
import CoreText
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

    private func pdf(withText: Bool) throws -> Data {
        let data = NSMutableData()
        var box = CGRect(x: 0, y: 0, width: 320, height: 240)
        let consumer = try XCTUnwrap(CGDataConsumer(data: data))
        let context = try XCTUnwrap(CGContext(consumer: consumer, mediaBox: &box, nil))
        context.beginPDFPage(nil)
        if withText {
            context.textPosition = CGPoint(x: 20, y: 100)
            CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: "Thursday")), context)
        }
        context.endPDFPage()
        context.closePDF()
        return data as Data
    }

    func testPDFRequiresText() throws {
        XCTAssertEqual(try PhoneTwinDocument.read(pdf(withText: true), extension: "pdf"), "Thursday")
        XCTAssertThrowsError(try PhoneTwinDocument.read(pdf(withText: false), extension: "pdf"))
    }
}
