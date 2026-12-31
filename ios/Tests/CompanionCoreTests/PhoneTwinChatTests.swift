import XCTest
@testable import CompanionCore

final class PhoneTwinChatTests: XCTestCase {
    func testDraftRanksPrimaryEvidenceFirstAndKeepsMultipleRequestedTopics() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let files = [
            ("Lưu trữ", "Người dùng không mua Cloud có thể chuyển bộ nhớ giữa các máy. Không hiện gói Cloud trong giao diện hiện tại."),
            ("Dọn máy", "Khi cần dọn máy chỉ xóa cache và dữ liệu kiểm thử đã cũ. Giữ thư viện dùng chung và công việc các tab đang chạy."),
            ("Phát hành", "Chỉ gộp khi QA và review đã sạch lỗi. Kiểm thử iOS trên MacBook có thể thay cho việc chờ tác vụ Apple. Windows vẫn phải đạt."),
            ("Cam kết", "Tài liệu sản phẩm chưa ghi ngày phát hành bản đồng bộ tự động.")
        ]
        for (name,body) in files {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:name,kind:"document",text:body),scope:"twin")
        }
        func draft(_ question: String) throws -> [String] {
            try chat.references(for:question,scope:"twin",drafting:true).map(\.name)
        }
        XCTAssertEqual(try draft("Nhắn nhóm thiết kế cách hỗ trợ người dùng chưa mua Cloud khi đổi máy. Có nên hiện nút bán Cloud không?").first, "Lưu trữ")
        XCTAssertEqual(try draft("Nhắn đội phát hành xem có gộp được không khi iOS đã qua trên MacBook, nhưng Windows vẫn đang chạy và chưa có kết quả review.").first, "Phát hành")
        XCTAssertEqual(try draft("Dặn đội dọn máy để tiết kiệm dung lượng khi có nhiều tab đang chạy.").first, "Dọn máy")
        let combined = try draft("Nhắn nhóm dọn máy khi có nhiều tab đang chạy, đồng thời tổng hợp cách chuyển bộ nhớ khi đổi máy bằng tệp Cloud.")
        XCTAssertTrue(Set(combined).isSuperset(of:["Dọn máy","Lưu trữ"]))
    }

    func testSellingPriceAndRecipientNamesSurviveDraftInstructions() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        func add(_ name: String, _ body: String) throws {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:name,kind:"document",text:body),scope:"twin")
        }
        func draft(_ question: String) throws -> [String] {
            try chat.references(for:question,scope:"twin",drafting:true).map(\.name)
        }
        try add("Sale","Giá bán gói A là 300.")
        for i in 1...4 { try add("Cost \(i)","Giá mua gói A là \(i)00.") }
        try add("Other","Bản ghi gói A mới.")
        XCTAssertEqual(try draft("Giá bán gói A?").first,"Sale")
        try add("Cloud","Cloud giá 20.")
        try add("Premium","Premium giá 50.")
        XCTAssertEqual(try draft("Nhắn đội Cloud xem giá bao nhiêu?").first,"Cloud")
        try add("Returns","Chính sách đổi trả của cửa hàng có quy định riêng về bảo hành.")
        try add("Warranty","Bảo hành 12 tháng.")
        XCTAssertTrue(try draft("Nhắn đội chăm sóc khách hàng chính sách đổi trả và bảo hành.").contains("Warranty"))
        try add("Cancel","Chưa giao: hủy miễn phí.")
        XCTAssertTrue(try draft("Nhắn đội chăm sóc khách hàng chính sách đổi trả khi chưa giao.").contains("Cancel"))
    }

    func testSellingSpellingAndRoutedExceptions() throws {
        func results(_ query: String, _ docs: [String]) throws -> Set<String> {
            let chat = try PhoneTwinChat(path:":memory:")
            for (i,text) in docs.enumerated() {
                try chat.saveDeviceSource(DeviceSource(scope:"twin",name:String(i),kind:"document",text:text),scope:"twin")
            }
            return Set(try chat.references(for:query,scope:"twin",drafting:true).map(\.name))
        }
        XCTAssertEqual(try results("Nhắn đội giá Mac Pro nhé.",["Mac Pro: 50 USD.","iPad Pro: 30 USD."]),["0"])
        XCTAssertEqual(try results("Nhắn đội giá Mac Pro, nhé.",["Mac Pro: 50 USD.","iPad Pro: 30 USD."]),["0"])
        for separator in [", ", "/", " & ", " + ", "; ", " và ", " hay ", " hoặc "] {
            let question = "Nhắn đội giá Mac\(separator)Windows nhé."
            XCTAssertEqual(try results(question,["Mac, Windows: 50 USD.","Windows: 30 USD đến 31/12."]),["0","1"],question)
        }
        XCTAssertEqual(try results("Dặn nhóm giá Mac Pro/Windows nhé.",["Mac Pro, Windows: 50 USD.","Windows: 30 USD đến 31/12."]),["0","1"])
        let offers = ["Mac Pro, Windows: 50 USD.","Windows: 30 USD đến 31/12.","iPad Pro: 30 USD.","Câu hỏi hay gặp.","Chọn hoặc bỏ."]
        for separator in [" và ", " hay ", " hoặc ", "/"] {
            let question = "Nhắn đội giá Mac Pro\(separator)Windows nhé."
            XCTAssertEqual(try results(question,offers),["0","1"],question)
        }
        let separate = ["Windows: 50 USD.","Mac Pro: 20 USD.","iPad Pro: 30 USD.","iPhone Pro: 35 USD.","Vision Pro: 45 USD."]
        XCTAssertEqual(try results("Nhắn đội giá Mac Pro và Windows nhé.",separate),["0","1"])
        XCTAssertEqual(try results("Nhắn đội giá “Mac” và “Windows” nhé.",["Mac, Windows: 50 USD.","Windows: 30 USD đến 31/12."]),["0","1"])
        XCTAssertEqual(try results("Nhắn đội giá Mac và Windows cho khách nhé.",["Mac, Windows: 50 USD.","Windows: 30 USD đến 31/12.","Khách mới được ưu đãi."]),["0","1"])
        XCTAssertEqual(try results("Nhắn đội giá Mac và Windows cho khách mới, Office cho khách cũ nhé.",
            ["Mac và Windows cho khách mới: 50 USD.","Office cho khách cũ: 30 USD."]),["0","1"])
        XCTAssertEqual(try results("Nhắn đội giá bán Mac cho khách A và Windows cho khách B nhé.",["Mac: 50 USD.","Windows: 30 USD."]),["0","1"])
        XCTAssertEqual(try results("Nhắn đội giá bán Mac và Windows cho khách A nhé.",["Giá bán Mac: 50 USD.","Windows: 30 USD."]),["0","1"])
        XCTAssertEqual(try results("Nhắn đội giá Office, 1Password nhé.",["Office, 1Password: 50 USD.","1Password: 30 USD đến 31/12."]),["0","1"])
        XCTAssertEqual(try results("Nhắn đội giá MacBook Pro M4 trước 31/12 nhé.",["MacBook Pro M4: 50 USD.","Bảng lương tháng 12."]),["0"])
        XCTAssertEqual(try results("Giá bán Cloud?",["Giá bán Cloud: 29 USD.","Giá bán Premium: 79 USD."]),["0"])
        XCTAssertEqual(try results("Giá bán Cloud?",["Cloud: 29 USD.","Giá bán Windows: 99 USD."]),["0"])
        XCTAssertEqual(try results("Giá bán Cloud?",["Giá bán Cloud: 29 USD.","Giá mua Cloud: 12 USD."]),["0"])
        XCTAssertEqual(try results("Giá bán Cloud?",["Giá mua Cloud: 12 USD. Giá bán Cloud: 29 USD."]),["0"])
        XCTAssertEqual(try results("Giá mua và giá bán Cloud?",["Giá mua Cloud: 12 USD.","Giá bán Cloud: 29 USD.","Giá mua Windows: 10 USD."]),["0","1"])
        XCTAssertEqual(try results("Giá mua và giá bán gói A?",["Giá mua gói A: 12 USD.","Giá bán gói A: 29 USD."]),["0","1"])
        XCTAssertEqual(try results("Nhắn đội giá bán bản Pro nhé.",["Giá bán Pro xem tại website.","Pro: 29 USD.","Giá bán Premium: 79 USD."]),["0","1"])
        XCTAssertEqual(try results("Giá bán gói A?",["Giá bán gói A xem tại website.","Bản cập nhật: Gói A 29 USD."]),["0","1"])
        XCTAssertEqual(try results("Giá bán gói A?",["Giá bán gói A: 29 USD.","Giá bán gói A chưa bao gồm VAT.","Giá mua gói A: 12 USD."]),["0","1"])
        XCTAssertEqual(try results("Giá bán gói A?",["Gói A: 29 USD.","Gói A chưa bao gồm VAT."]),["0","1"])
        XCTAssertEqual(try results("Giá bán Cloud gói A?",["Cloud gói A: 29 USD.","Windows gói A: 12 USD."]),["0"])
        XCTAssertEqual(try results("Giá bán Cloud gói A?",["Giá bán Cloud gói A xem tại website.","Cloud gói A: 29 USD.","Windows gói A: 12 USD."]),["0","1"])
        XCTAssertEqual(try results("Giá bán gói A?",["Giá bán gói A: 29 USD.\nKhách yêu cầu hóa đơn.","Giá bán gói A chưa bao gồm VAT."]),["0","1"])
        let claims = (10...14).map { "Khách nói gói A \($0) USD." }
        XCTAssertEqual(try results("Giá bán gói A?",["Giá bán gói A là 300."] + claims),["0"])
        XCTAssertEqual(try results("Giá bán gói A?",["Giá bán gói A là 300.","  Khách nói gói A 10 USD.".decomposedStringWithCanonicalMapping]),["0"])
        XCTAssertEqual(try results("Giá bán gói A?",["Giá bán gói A: 29 USD.","Giá bán gói A chưa bao gồm VAT.\nKhách nói đã bao gồm.",
            "Giá bán gói B: 40 USD.\nKhách nói gói A 10 USD."]),["0","1"])
        XCTAssertEqual(try results("Giá bán gói A?",["Giá bán gói A: 29 USD.","Thông tin gói A.\nKhách nói giá bán gói A 12 USD."]),["0"])
        XCTAssertEqual(try results("Giá bán gói A?",["Giá bán gói A: 29 USD.","Gói A chưa bao gồm VAT.\nKhách nói đã gồm.",
            "Gói A: 19 USD đến 31/12.\nKhách yêu cầu hóa đơn."]),["0","1","2"])
        XCTAssertEqual(try results("Nhắn đội giá bán Cloud nhé.",["Giá bán Cloud xem tại website.","Cloud: 29 USD."]),["0","1"])
        XCTAssertEqual(try results("Giá bán bàn?",["Bàn: 40 USD.","Ghế: 20 USD."]),["0"])
        XCTAssertEqual(try results("Giá bán bàn?",["Bàn: 40 USD.".decomposedStringWithCanonicalMapping,"Giá bán ghế: 20 USD.","Bản Pro: 29 USD."]),["0"])
        XCTAssertEqual(try results("Nhắn đội giá bán bàn và ghế nhé.",["Bàn: 30 USD.","Ghế: 20 USD.","Giá bán kệ: 50 USD."]),["0","1"])
        XCTAssertEqual(try results("Giá bán?",["Giá bán là 55 USD.".decomposedStringWithCanonicalMapping]),["0"])
        XCTAssertEqual(try results("Nhắn đội Cloud xem chính sách hoàn tiền trong thời gian thử nghiệm.",
            ["Chính sách hoàn tiền trong thời gian thử nghiệm: 100%.","Cloud: không hoàn."]),["0","1"])
        XCTAssertEqual(try results("Nhắn đội chăm sóc khách hàng chính sách đổi trả và bao hanh.",
            ["Chính sách đổi trả hàng trong 30 ngày.","Bảo hành 12 tháng."]),["0","1"])
    }

    func testPrivatePriceBlocksKeepTheirCustomerAcrossEveryPlan() throws {
        func quote(_ query:String, _ body:String) throws -> [String] {
            let chat = try PhoneTwinChat(path:":memory:")
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Prices",kind:"document",text:body),scope:"twin")
            return try chat.references(for:query,scope:"twin",drafting:true).map(\.text)
        }
        let annual = "What is the annual sale price of Plan A for Beta?"
        let first = "For Acme only:\nMonthly prices:\nCurrency: USD\nPlan A: 19 USD.\n"
        let second = "For Beta only:\nPlan A: 249 EUR annually."
        XCTAssertEqual(try quote(annual,first+second),[second])
        let defaults = "Annual prices:\nCurrency: EUR\n"
        let beta = "For Beta only:\nPlan A: 249 EUR."
        XCTAssertEqual(try quote(annual,defaults+first+beta),[defaults+beta])
        XCTAssertEqual(try quote(annual,first+defaults+beta),[defaults+beta])
        let acmeTerms = "Chỉ cho Acme:\nGói A: 19 USD.\nGói B: 29 USD.\nTất cả các gói đã gồm VAT."
        let betaTerms = "Chỉ cho Beta:\nGói A: 39 USD.\nGói B: 49 USD.\nTất cả các gói chưa gồm VAT."
        let terms = acmeTerms+"\n"+betaTerms
        XCTAssertEqual(try quote("Giá bán gói A cho Acme?",terms),["Chỉ cho Acme:\nGói A: 19 USD.\nTất cả các gói đã gồm VAT."])
        XCTAssertEqual(try quote("Giá bán gói A cho Beta?",terms),["Chỉ cho Beta:\nGói A: 39 USD.\nTất cả các gói chưa gồm VAT."])
        XCTAssertEqual(try quote("Giá bán gói A và gói B cho Acme?",terms),[acmeTerms])
        let claim = "Chỉ cho Acme:\nKhách nói “Gói B: 10 USD.\nGói A: 12 USD.”"
        XCTAssertTrue(try quote("Giá bán gói A cho Acme?",claim).isEmpty)
        let a = "Gói A: 19 USD.", b = "Gói B: 29 USD.", publicOffer = "Gói C: 39 USD."
        for plans in [[a,b],[b,a]] {
            let block = "Chỉ cho Acme:\n"+plans.joined(separator:"\n")
            for body in [block,publicOffer+"\n"+block] {
                XCTAssertEqual(try quote("Giá bán gói A cho Acme?",body),["Chỉ cho Acme:\n"+a])
                XCTAssertTrue(try quote("Giá bán gói A cho Beta?",body).isEmpty)
            }
            XCTAssertEqual(try quote("Giá bán gói C cho Beta?",publicOffer+"\n"+block),[publicOffer])
            let other = "Chỉ cho Beta:\nGói A: 49 USD.\nGói B: 59 USD."
            for body in [block+"\n"+other,other+"\n"+block] {
                XCTAssertEqual(try quote("Giá bán gói A và gói B cho Acme?",body),[block])
            }
        }
    }

    func testSaleQuotesPreserveSubjectsSpeakersAndIndependentEvidence() throws {
        func quotes(_ query:String, _ docs:[String], skill:String? = nil) throws -> Set<String> {
            let chat = try PhoneTwinChat(path:":memory:")
            for (index,text) in docs.enumerated() {
                try chat.saveDeviceSource(DeviceSource(scope:"twin",name:String(index),kind:"document",text:text),scope:"twin")
            }
            if let skill { try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Guide",kind:"skill",text:skill),scope:"twin") }
            return Set(try chat.references(for:query,scope:"twin",drafting:true).map(\.text))
        }
        let query = "Giá bán gói A?", price = "Giá bán gói A: 29 USD."
        for separator in [", ", " và ", " / ", " · "] {
            let row = "Gói A cho Acme: giá vốn 10.000 đồng" + separator + "giá bán 15.000 đồng."
            XCTAssertEqual(try quotes("Giá bán gói A cho Acme?", [row]), ["Gói A cho Acme:\ngiá bán 15.000 đồng."])
            XCTAssertTrue(try quotes("Giá bán gói A cho Beta?", [row]).isEmpty)
        }
        for cost in ["giá mua","giá vốn","giá nội bộ"] {
            let pair = "\(cost) 10 USD, giá bán 15 USD."
            XCTAssertEqual(try quotes("Giá bán gói A cho Acme?",["Gói A cho Acme: "+pair,price]),["Gói A cho Acme:\ngiá bán 15 USD."])
            XCTAssertEqual(try quotes("Giá bán Cloud gói A?",["Cloud gói A: "+pair,"Galaxy gói A: giá bán 33 USD."]),["Cloud gói A:\ngiá bán 15 USD."])
            let claim = "\(cost) 10 USD, giá bán gói A 12 USD."
            for customer in ["Khách nói "+claim,"Khách nói: “"+claim+"”"] {
                XCTAssertTrue(try quotes(query,[customer]).isEmpty)
                XCTAssertEqual(try quotes(query,[customer,price]),[price])
                XCTAssertEqual(try quotes(query,[customer+"\nNgười bán: "+price]),["Người bán: "+price])
            }
        }
        let sized = "Giá bán gói A cho 5 người dùng?", general = "Giá bán gói A: 129 USD."
        let cap = "Gói A tối đa 6 người dùng.", exact = "Giá bán gói A cho 5 người dùng: 159 USD."
        XCTAssertEqual(try quotes(sized,[general,cap]),[general,cap])
        XCTAssertEqual(try quotes(sized,[general,cap,exact]),[cap,exact])
        let over = "Giá bán gói A cho 8 người dùng?", eight = "Giá bán gói A cho 8 người dùng: 189 USD."
        XCTAssertEqual(try quotes(over,[general,cap]),[cap])
        XCTAssertEqual(try quotes(over,[general,cap,eight]),[cap,eight])
        XCTAssertEqual(try quotes(over,[general],skill:cap),[general])
        XCTAssertEqual(try quotes(over,[general,"Gói A tối đa 6 người dùng: 99 USD.","Gói A cho Beta tối đa 6 người dùng."]),[general])
        let products = ["Giá bán chuột: 15 USD.","Giá bán bàn phím: 25 USD."]
        for recipient in ["khách","đội kinh doanh"] {
            XCTAssertEqual(try quotes("Nhắn \(recipient) giá bán chuột và bàn phím.",products),Set(products))
        }
        let cloud = "Giá bán Cloud: 29 USD."
        XCTAssertEqual(try quotes("Giá bán Cloud?",[cloud],skill:"Viết 2 câu.\nGiá bán Windows: miễn phí."),[cloud,"Viết 2 câu."])
        let style = "Xưng mình, viết 2 câu."
        XCTAssertEqual(try quotes("Nhắn khách giá bán chuột và bàn phím.",products,skill:style+"\nGiá bán Windows: miễn phí."),Set(products+[style]))
        XCTAssertEqual(try quotes("What is the sale price for Plan A?",["Plan A: 19 USD.\nInternal cost: 11 USD."]),["Plan A: 19 USD."])
        for label in ["sale price","selling price","retail price"] {
            let request = "What is Plan A's \(label) for Acme?", fallback = "Plan A: 39 USD."
            let subject = "Plan A for Acme:", publicRate = "\(label) 19 USD."
            for gap in [", ",". ",".\n"] {
                let pair = subject+" internal cost 11 USD"+gap+publicRate
                XCTAssertEqual(try quotes(request,[pair,fallback]),[subject+"\n"+publicRate],pair)
            }
            let reverse = subject+" \(label) 19 USD"
            XCTAssertEqual(try quotes(request,[reverse+", internal cost 11 USD.",fallback]),[reverse])
            XCTAssertEqual(try quotes(request,["Internal cost: 11 USD.\n"+reverse,fallback]),[reverse])
            let declared = "\(label) for Plan A for Acme: 19 USD."
            let cost = "Internal cost for Plan A: 11 USD."
            for text in [cost+"\n"+declared,declared+"\n"+cost,"Internal cost:\nPlan A: 11 USD.\n"+declared] {
                XCTAssertEqual(try quotes(request,[text,fallback]),[declared],text)
            }
            XCTAssertTrue(try quotes(request,["Internal cost:\nPlan A for Acme: 11 USD."]).isEmpty)
        }
    }

    func testSaleContextOmitsOnlyPurchaseLinesAndKeepsPastedSourceIntact() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let source = DeviceSource(scope:"twin",name:"Prices",kind:"text",text:"Gói A: 29 USD.\nGiá mua gói B: 12 USD.")
        try chat.saveDeviceSource(source,scope:"twin")
        XCTAssertEqual(try chat.references(for:"Giá bán gói A?",scope:"twin",drafting:true).map(\.text),["Gói A: 29 USD."])
        XCTAssertEqual(try chat.deviceSource(XCTUnwrap(chat.deviceSources("twin").first)),source)
    }

    func testDraftKeepsSharedTermsAndDependenciesWithoutGuessingAtMixedColumns() throws {
        func evidence(_ text:String, _ query:String = "Nhắn cho khách giá bán gói A") throws -> String {
            let chat = try PhoneTwinChat(path:":memory:")
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Plans",kind:"document",text:text),scope:"twin")
            return try chat.references(for:query,scope:"twin",drafting:true).map(\.text).joined(separator:"\n")
        }
        for dependency in ["Plan A requires Plan B.","Plan A: 19 USD.\nRequires Plan B."] {
            XCTAssertEqual(try evidence(dependency,"Does Plan A require Plan B?"),dependency)
        }
        let mixed = "Giá mua và giá bán:\nGói A: 50.000đ / 75.000đ\nGói B: 90.000đ / 155.000đ"
        for title in ["Giá mua và giá bán","Giá bán / mua","Giá mua, giá bán"] {
            XCTAssertEqual(try evidence(mixed.replacingOccurrences(of:"Giá mua và giá bán",with:title)),"")
        }
        let limited = try evidence("Giá bán gói A: 120 USD.\n"+mixed+"\nChính sách: Gói A tối đa 5 người dùng.")
        XCTAssertTrue(limited.contains("120 USD") && limited.contains("tối đa 5") && !limited.contains("50.000đ"))
        for term in ["Chưa bao gồm VAT cho cả hai gói.","Áp dụng cho cả hai gói: trả trước 12 tháng","- Tất cả các gói chưa bao gồm VAT."] {
            let answer = try evidence("Gói A 75.000đ. Gói B 95.000đ.\n"+term)
            XCTAssertTrue(answer.contains(term) && !answer.contains("95.000đ"))
        }
        let tax = try evidence("Giá bán gói A 120.000đ. Gói B 150.000đ. Gói C 180.000đ. Tất cả các gói chưa bao gồm VAT.")
        XCTAssertTrue(tax.contains("120.000đ") && tax.contains("chưa bao gồm VAT"))
        XCTAssertFalse(tax.contains("150.000đ") || tax.contains("180.000đ"))
        let policy = try evidence("Gói A: giá bán 75.000đ, giá mua 50.000đ. Chính sách: không hoàn tiền cho gói A.")
        XCTAssertTrue(policy.contains("75.000đ") && policy.contains("không hoàn tiền") && !policy.contains("50.000đ"))
        XCTAssertTrue(try evidence("Gói A: giá bán 75.000đ, giá mua 50.000đ. Gói A không hoàn tiền.").contains("không hoàn tiền"))
        for term in ["Chính sách: Gói A có phụ phí 5.000đ.","Chính sách: Gói A chỉ miễn phí vận chuyển nếu mua 5 bộ."] {
            for label in ["giá mua","giá mua:"] {
                let answer = try evidence("Gói A: giá bán 75.000đ, \(label) 50.000đ. "+term)
                XCTAssertTrue(answer.contains("75.000đ") && answer.contains(term) && !answer.contains("50.000đ"))
            }
        }
        for group in ["both plans","all plans"] {
            let terms = "VAT excluded for \(group)."
            let answer = try evidence("Plan A 19 USD. Plan B 25 USD.\n"+terms,"Price for Acme, Plan A?")
            XCTAssertTrue(answer.contains("19 USD") && answer.contains(terms) && !answer.contains("25 USD"))
            let restricted = "Plan A 19 USD. Plan B 25 USD. For Acme only, \(group) exclude VAT."
            XCTAssertTrue(try evidence(restricted,"Price for Acme, Plan A?").contains("For Acme only,"))
            XCTAssertEqual(try evidence(restricted,"Price for Beta, Plan A?"),"")
        }
        for internalPrice in [
            "Giá mua nội bộ\nGói A: 17 USD.", "Giá mua (nội bộ)\nGói A: 17 USD.",
            "Bảng giá mua tháng 12\nGói A: 17 USD.", "Nội bộ: giá mua gói B 12 USD, gói A 17 USD.",
            "Giá mua: gói B 12 USD\nGói A 17 USD.", "Chính sách: giá mua gói B 12 USD.\nGói A 17 USD."
        ] {
            XCTAssertEqual(try evidence(internalPrice),"",internalPrice)
            let retail = try evidence(internalPrice + "\nGiá bán gói A: 29 USD.")
            XCTAssertTrue(retail.contains("29 USD") && !retail.contains("17 USD") && !retail.contains("12 USD"),internalPrice)
        }
        for claim in ["Khách nói rằng\ngói A giá 9 USD.", "Khách nói: tôi đã được báo\nGói A 9 USD."] {
            XCTAssertEqual(try evidence(claim),"")
            XCTAssertEqual(try evidence(claim + "\nChủ: Giá bán gói A 49 USD."),"Chủ: Giá bán gói A 49 USD.")
        }
        XCTAssertTrue(try evidence("Giá bán gói A 49 USD. Khách nói đắt, Chủ: Chỉ cho Acme.", "Giá bán gói A cho Acme?").contains("Chỉ cho Acme"))
        for suffix in ["chỉ cho Acme.", "chỉ cho Acme", "chưa gồm VAT.", "chỉ khi trả trước", "tối đa 5 người dùng."] {
            let target = "Giá bán gói A: 19 USD cho Beta."
            XCTAssertEqual(try evidence("Giá bán gói B: 30 USD, \(suffix)\n\(target)", "Giá bán gói A cho Beta?"),target)
        }
        let vatTerms = "Chính sách: Gói A chưa bao gồm VAT."
        let quote = try evidence("Giá mua nội bộ\nGói A: 9 USD.\n\(vatTerms)\nGiá bán gói A: 19 USD.")
        XCTAssertTrue(quote.contains(vatTerms) && quote.contains("19 USD") && !quote.contains(" 9 USD."))
        let fee = try evidence("Giá mua nội bộ\nGói A: 9 USD.\nChính sách: Gói A phụ thu 5 USD.\nGiá bán gói A: 19 USD.")
        XCTAssertTrue(fee.contains("5 USD") && fee.contains("19 USD") && !fee.contains(" 9 USD"))
        let attributed = "Giá bán gói A: 19 USD. Khách nói đắt — Chủ: Chỉ cho Acme."
        XCTAssertEqual(try evidence(attributed,"Giá bán gói A cho Beta?"),"")
        XCTAssertTrue(try evidence(attributed,"Giá bán gói A cho Acme?").contains("Chỉ cho Acme"))
        for lead in ["Nếu trả trước, ", "Khi mua kèm gói B, ", "Nếu mua gói B, ", "Nếu đã đăng ký gói B, ", "Chỉ cho Acme, ", "Chỉ cho Acme:\n"] {
            let source = "Giá bán gói B: 30 USD.\n" + lead + "Giá bán gói A: 19 USD."
            XCTAssertEqual(try evidence(source,"Giá bán gói B cho Beta?"),"Giá bán gói B: 30 USD.")
            let inline = source.replacingOccurrences(of:".\n",with:". ")
            XCTAssertTrue(try evidence(inline,"Giá bán gói A cho Acme?").contains(lead.trimmingCharacters(in:CharacterSet(charactersIn:", \n"))))
            let retail = try evidence(source,"Giá bán gói A cho Acme?")
            XCTAssertTrue(retail.contains(lead.trimmingCharacters(in:CharacterSet(charactersIn:", \n"))) &&
                retail.contains("19 USD") && !retail.contains("30 USD"),lead)
            if lead.contains("Acme") { XCTAssertEqual(try evidence(source,"Giá bán gói A cho Beta?"),"") }
        }
        for lead in ["Chỉ cho Acme, nếu trả trước, ", "Chỉ cho Acme, nếu mua gói B, ",
            "- Nếu mua gói B, chỉ cho Acme, ", "**Nếu mua gói B**, chỉ cho Acme, ",
            "Nếu mua gói B, chỉ cho Acme, ", "Chỉ cho Acme:\r\n","Chỉ cho Acme,\r\nnếu đã đăng ký gói B,\r\n"] {
            let source = "Giá bán gói B: 30 USD.\r\n" + lead + "Giá bán gói A: 19 USD."
            let allowed = try evidence(source,"Giá bán gói A cho Acme?")
            XCTAssertTrue(allowed.contains("19 USD") && allowed.contains("cho Acme") && !allowed.contains("30 USD"),lead)
            XCTAssertEqual(try evidence(source,"Giá bán gói A cho Beta?"),"",lead)
            XCTAssertEqual(try evidence(source,"Giá bán gói B cho Beta?"),"Giá bán gói B: 30 USD.",lead)
        }
        for gap in [". ", "; ", "； "] {
            let source = "Giá bán gói A: 19 USD.\nChỉ cho Acme" + gap + "Giá bán gói B: 29 USD."
            XCTAssertEqual(try evidence(source,"Giá bán gói B cho Beta?"),"Giá bán gói B: 29 USD.",gap)
        }
        for sheet in ["Plan A for Acme: contact sales.\nFor Beta only, Plan B: 29 USD.", "Plan A for Acme: contact sales.\nPlan B for Beta: 29 USD.",
            "Plan A for Acme:\n19 USD.\nPlan B for Beta:\n29 USD."] {
            let answer = try evidence(sheet,"How much is Plan B for Beta?")
            XCTAssertTrue(answer.contains("29 USD") && !answer.contains("Acme") && !answer.contains("19 USD"),sheet)
            XCTAssertEqual(try evidence(sheet,"How much is Plan B for Delta?"),"",sheet)
            XCTAssertEqual(try evidence(sheet,"How much is Plan B for Acme?"),"",sheet)
        }
        for rows in [
            ["For Acme only, Plan A: 19 USD.", "For Beta only, Plan A: 29 USD."],
            ["Plan A for Acme: 19 USD.", "Plan A for Beta: 29 USD."],
            ["Plan A for Acme:\n19 USD.", "Plan A for Beta:\n29 USD."],
            ["For Acme only:\nPlan A: 19 USD.", "For Beta only:\nPlan A: 29 USD."],
            ["Monthly prices:\nPlan A for Acme: 19 USD.", "Annual prices:\nPlan A for Beta: 299 USD."],
            ["Currency: EUR\nPlan A for Acme: 19", "Currency: USD\nPlan A for Beta: 29"],
            ["For Acme only:\nMonthly prices:\nPlan A: 19 USD.", "For Beta only:\nAnnual prices:\nPlan A: 299 USD."],
            ["For Acme only:\nCurrency: EUR\nPlan A: 19", "For Beta only:\nCurrency: USD\nPlan A: 29"]
        ] {
            let sheet = rows.joined(separator:"\r\n")
            XCTAssertEqual(try evidence(sheet,"How much is Plan A for Acme?"),rows[0])
            XCTAssertEqual(try evidence(sheet,"How much is Plan A for Beta?"),rows[1])
            XCTAssertEqual(try evidence(sheet,"How much is Plan A for Delta?"),"")
        }
        let byClient = "For Acme only:\nMonthly prices:\nPlan A: 19 USD.\nFor Beta only:\nAnnual prices:\nPlan B: 299 USD."
        XCTAssertEqual(try evidence(byClient,"How much is Plan B for Acme monthly?"),"")
        XCTAssertEqual(try evidence(byClient,"How much is Plan B for Beta annually?"),"For Beta only:\nAnnual prices:\nPlan B: 299 USD.")
        let publicOffer = "Plan A: 19 USD.\nFor Acme only:\nPlan B: 29 USD.\nFor Beta only:\nPlan B: 39 USD."
        XCTAssertEqual(try evidence(publicOffer,"How much is Plan A?"),"Plan A: 19 USD.")
        XCTAssertEqual(try evidence(publicOffer,"How much is Plan A for Delta?"),"Plan A: 19 USD.")
        let publicWithRates = "Plan A: 19 USD.\nFor Acme only:\nMonthly prices:\nPlan B: 29 USD.\nFor Beta only:\nAnnual prices:\nPlan B: 39 USD."
        XCTAssertEqual(try evidence(publicWithRates,"How much is Plan A for Delta?"),"Plan A: 19 USD.")
        XCTAssertEqual(try evidence(publicWithRates,"How much is Plan B for Beta?"),"For Beta only:\nAnnual prices:\nPlan B: 39 USD.")
        XCTAssertEqual(try evidence(publicWithRates,"How much is Plan B for Delta?"),"")
        let multi = "Monthly prices:\nFor Acme only\nPlan K $19\nPlan L $29\nAnnual prices:\nFor Beta only\nPlan K $199\nPlan L $299"
        XCTAssertEqual(try evidence(multi,"What is Plan L monthly for Beta?"),"")
        XCTAssertEqual(try evidence(multi,"How much is Plan L for Delta?"),"")
        XCTAssertEqual(try evidence(multi,"How much is Plan L for Beta?"),"Annual prices:\nFor Beta only\nPlan L $299")
        let publicPrice = "Giá bán gói B: 29 USD."
        for gap in ["; ", ". ", "\n"] {
            let costs = "Giá vốn: Gói A 17 USD"+gap+"Gói B 19 USD."
            XCTAssertEqual(try evidence(costs,"Giá bán gói B?"),"")
            XCTAssertEqual(try evidence(costs+"\n"+publicPrice,"Giá bán gói B?"),publicPrice)
        }
        for source in ["Giá vốn gói A: 17 USD. \(publicPrice)", "\(publicPrice) Giá vốn gói A: 17 USD.", "Giá bán gói B: 29 USD (giá vốn 17 USD)."] {
            XCTAssertEqual(try evidence(source,"Nhắn cho khách giá bán gói B"),publicPrice)
        }
        let paired = try evidence("Gói B: giá vốn 17 USD, giá bán 29 USD.","Giá bán gói B?")
        XCTAssertTrue(paired.contains("29 USD") && !paired.contains("17 USD"))
        let marked = "Giá mua: gói A 12 USD, gói B 15 USD.\nGói B: 17 USD (giá vốn).\nGiá bán gói B: 29 USD."
        XCTAssertEqual(try evidence(marked,"Giá bán gói B?"),"Giá bán gói B: 29 USD.")
        let feature = "Plan A includes monthly reports."
        let options = "Plan B for Acme: email support.\n\(feature)\nPlan B for Beta: phone support."
        XCTAssertEqual(try evidence(options,"What does Plan A include?"),feature)
        let clauses = "Plan A for Acme: 19 USD.\nPlan A for Beta: 29 USD.\nAll prices exclude VAT."
        XCTAssertEqual(try evidence(clauses,"How much is Plan A for Acme?"),"Plan A for Acme: 19 USD.\nAll prices exclude VAT.")
        let periods = "Monthly prices:\nPlan A for Acme: 19 USD.\nAnnual prices:\nPlan A for Beta: 299 USD."
        XCTAssertEqual(try evidence(periods,"How much is Plan A for Beta monthly?"),"")
        XCTAssertTrue(try evidence(periods,"How much is Plan A for Beta annually?").contains("Annual prices:"))
        let response = "Người bán: Gói A phải trả trước."
        let owner = try evidence("Gói A 80.000đ. Khách nói giá 20.000đ. "+response)
        XCTAssertTrue(owner.contains("80.000đ") && owner.contains("phải trả trước") && !owner.contains("20.000đ"))
        XCTAssertFalse(try evidence("Gói A 80.000đ. Khách nói “giá 20.000đ. "+response+"”").contains("phải trả trước"))
    }

    func testSalePassagesKeepOfficialPricesAndTermsWithTheirPlans() throws {
        func evidence(_ query:String, _ sources:[String], kind:String = "document") throws -> Set<String> {
            let chat = try PhoneTwinChat(path:":memory:")
            for (index,text) in sources.enumerated() {
                try chat.saveDeviceSource(DeviceSource(scope:"twin",name:String(index),kind:kind,text:text),scope:"twin")
            }
            return Set(try chat.references(for:query,scope:"twin",drafting:true).map(\.text))
        }
        let sale = "Giá bán gói A?", both = "Giá mua và giá bán gói A?"
        let price = "Giá bán gói A: 29 USD.", cost = "Giá mua gói A: 12 USD."
        let implicit = "Bản cập nhật: Gói A 29 USD.", policy = "Chính sách giá bán gói A: 29 USD."
        let approval = "Gói A cần phê duyệt trước khi bán."
        let heading = "Giá mua:\nGói A: 12 USD."
        XCTAssertEqual(try evidence(sale,[heading,price]),[price])
        XCTAssertEqual(try evidence(sale,[heading+"\nGói B: 15 USD.\nGiá bán:\nGói A: 29 USD."],kind:"text"),["Giá bán:\nGói A: 29 USD."])
        XCTAssertEqual(try evidence(both,[cost+"\nKhách nói giá bán gói A 19 USD.",policy]),[cost,policy])
        XCTAssertEqual(try evidence(both,[implicit,cost]),[implicit,cost])
        XCTAssertEqual(try evidence(both,[cost+"\n"+price,policy,approval]),[cost+"\n"+price,policy,approval])
        XCTAssertEqual(try evidence(sale,[price,approval+"\nKhách nói không cần."]),[price,approval])
        XCTAssertEqual(try evidence(sale,[price,"Gói A ra mắt năm 2024.\nKhách nói gói A giá 12 USD."]),[price])
        XCTAssertEqual(try evidence(sale,[price,"Thông tin gói A.\nGói B chưa bao gồm VAT."]),[price])
        XCTAssertEqual(try evidence("Giá mua và giá bán Cloud gói A?",["Cloud gói A: 29 USD.","Giá mua Cloud gói A: 12 USD.",
            "Giá mua Windows gói A: 10 USD.","Giá bán Cloud gói B: 35 USD."]),["Cloud gói A: 29 USD.","Giá mua Cloud gói A: 12 USD."])
        let mac = "Giá bán Mac: 50 USD.", windows = "Giá bán Windows: 30 USD."
        XCTAssertEqual(try evidence("Nhắn đội giá bán Mac cho khách A, cho khách B giá bán Windows nhé.",[mac,windows]),[mac,windows])
        XCTAssertEqual(try evidence("Giá bán áo mưa?",["Giá bán áo mưa: 50 USD.","Áo sơ mi: 30 USD."]),["Giá bán áo mưa: 50 USD."])
        let refund = "Khi hủy, hoàn 50% giá mua."
        XCTAssertEqual(try evidence("Nhắn đội bán hàng về chính sách hoàn tiền cho khách khi hủy.",[refund],kind:"text"),[refund])
    }

    func testSaleEvidencePreservesOwnerGuidanceRestrictionsAndAttribution() throws {
        func evidence(_ query:String, _ sources:[(String,String)]) throws -> Set<String> {
            let chat = try PhoneTwinChat(path:":memory:")
            for (index,source) in sources.enumerated() {
                try chat.saveDeviceSource(DeviceSource(scope:"twin",name:String(index),kind:source.0,text:source.1),scope:"twin")
            }
            return Set(try chat.references(for:query,scope:"twin",drafting:true).map(\.text))
        }
        let sale = "Giá bán gói A?", price = "Giá bán gói A: 29 USD."
        let acme = "Giá bán gói A: 19 USD.\nChỉ cho Acme."
        let restricted = [("text",acme+"\nKhách yêu cầu hóa đơn.")]
        XCTAssertTrue(try evidence("Giá bán gói A cho Beta?",restricted).isEmpty)
        XCTAssertEqual(try evidence("Giá bán gói A cho Acme?",restricted),[acme])
        XCTAssertEqual(try evidence(sale,[("document",price+"\nKhách nói:\nGói A: 19 USD.")]),[price])
        XCTAssertEqual(try evidence(sale,[("document",price),("text","Giá mua:\nGói A: 12 USD.\nKhách yêu cầu hóa đơn.")]),[price])
        let example = "Ví dụ:\nKhách nói giá bán gói A đã gồm thuế là 19 USD."
        XCTAssertEqual(try evidence("Giá bán gói A đã gồm thuế?",[("document",price),("skill",example)]),[price])
        let style = "Trả lời ngắn gọn."
        XCTAssertEqual(try evidence(sale,[("document",price),("skill",style+"\nVí dụ:\nKhách nói:\nGói A: 19 USD.")]),[price,style])
        for verb in ["mua","bán"] {
            let q = "Giá \(verb) gói A?", value = "Giá \(verb) gói A: 29 USD."
            for quote in ["Khách nói: “19 USD.”","Khách nói: “Miễn phí.”"] {
                XCTAssertEqual(try evidence(q,[("document",value),("skill",style+"\n"+quote)]),[value,style])
                XCTAssertEqual(try evidence(q,[("document",value),("skill","Ví dụ:\n"+quote)]),[value])
            }
            let length = "Viết 2 câu.".decomposedStringWithCanonicalMapping
            XCTAssertEqual(try evidence(q,[("document",value),("skill",length)]),[value,length])
        }
        let unrelated = "Thông tin gói A.\nGiá bán gói B: 19 USD.\nKhách nói gói A 12 USD."
        XCTAssertEqual(try evidence(sale,[("document",price),("document",unrelated)]),[price])
        let limit = "Gói A tối đa 5 người dùng.", vat = "Gói A:\nChưa bao gồm VAT."
        XCTAssertEqual(try evidence(sale,[("document",price),("document",limit),("text",vat)]),[price,limit,vat])
        XCTAssertEqual(try evidence(sale,[("document",price),("document","Thông tin gói A.\nGói B:\nChưa bao gồm VAT.")]),[price])
        let limited = [("document",price+"\nTối đa 5 người dùng.\nKhách nói 10 người dùng.")]
        XCTAssertTrue(try evidence("Giá bán gói A cho 10 người dùng?",limited).isEmpty)
        XCTAssertEqual(try evidence("Giá bán gói A cho 4 người dùng?",limited),[price+"\nTối đa 5 người dùng."])
        let cloud = "Giá bán Cloud: 29 USD.", terms = "Mọi giá bán đều chưa bao gồm VAT."
        XCTAssertEqual(try evidence("Giá bán Cloud?",[("document",cloud),("text",terms),("text",style),("text","Giá mua Cloud: 12 USD."),
            ("text","Khách nói:\nCloud: 19 USD.")]),[cloud,terms,style])
        let both = "Giá mua gói A: 12 USD.\n"+price
        XCTAssertEqual(try evidence("Giá mua và giá bán gói A?",[("document",both),("document","Gói A có chat và email.")]),[both])
        let mac = "Giá bán Mac: 50 USD.", windows = "Giá bán Windows: 30 USD."
        XCTAssertEqual(try evidence("Nhắn cho khách A biết Mac bán giá bao nhiêu và Windows bán giá bao nhiêu nhé.",
            [("document",mac),("document",windows)]),[mac,windows])
        XCTAssertEqual(try evidence("Nhắn đội giá bán Mac cho khách A và cho khách B biết Windows giá bao nhiêu nhé.",
            [("document",mac),("document","Windows: 30 USD.")]),[mac,"Windows: 30 USD."])
    }

    func testSaleSectionsKeepRecipientRestrictionsAndPlanIdentity() throws {
        func passages(_ query:String, _ sources:[String]) throws -> [String] {
            let chat = try PhoneTwinChat(path:":memory:")
            for (index,source) in sources.enumerated() {
                try chat.saveDeviceSource(DeviceSource(scope:"twin",name:String(index),kind:"document",text:source),scope:"twin")
            }
            return try chat.references(for:query,scope:"twin",drafting:true).map(\.text)
        }
        let beta = "Giá bán gói A cho Beta?", acme = "Giá bán gói A cho Acme?"
        let restricted = "Giá bán gói A: 19 USD."
        for suffix in ["Khách nói:\nCần hóa đơn.\n\nChủ: Chỉ cho Acme.","Khách nói:\nCần hóa đơn.\nChủ: Chỉ cho Acme.",
                       "Chỉ cho Acme, giá bán gói B: 29 USD.","Chỉ cho Acme. Giá bán gói B: 29 USD.",
                       "Chỉ cho Acme; giá bán gói B: 29 USD.","Chỉ cho Acme； giá bán gói B: 29 USD."] {
            let source = restricted + "\n" + suffix
            let next = suffix.hasPrefix("Chỉ cho Acme,")
            let denied = next ? "Giá bán gói B cho Beta?" : beta
            let allowed = next ? "Giá bán gói B cho Acme?" : acme
            XCTAssertTrue(try passages(denied,[source]).isEmpty,suffix)
            let offer = try XCTUnwrap(passages(allowed,[source]).first,suffix)
            XCTAssertTrue(offer.contains(next ? "29 USD" : restricted) && offer.contains("Chỉ cho Acme"),suffix)
            XCTAssertFalse(offer.contains("hóa đơn") || offer.contains(next ? "19 USD" : "29 USD"),suffix)
            if next { XCTAssertEqual(try passages(beta,[source]),[restricted]) }
        }
        for source in ["Giá bán gói A: 19 USD; Khách nói “đắt”; Chủ: Chỉ cho Acme.",
                       "Giá bán gói A: 19 USD; Khách nói \"đắt\nChủ: 10 USD.\"; Chủ: Chỉ cho Acme.",
                       "Giá bán gói A: 19 USD; Customer says \"10 USD\"; Owner: Chỉ cho Acme; Khách nói “đắt”"] {
            XCTAssertTrue(try passages(beta,[source]).isEmpty,source)
            let offer = try XCTUnwrap(passages(acme,[source.decomposedStringWithCanonicalMapping]).first,source)
            XCTAssertTrue(offer.contains("19 USD") && offer.contains("Chỉ cho Acme"),source)
            XCTAssertFalse(offer.contains("10 USD") || offer.contains("đắt"),source)
        }
        for (open,close) in [("\"","\""),("“","”"),("«","»")] {
            XCTAssertTrue(try passages(beta,[open+"Khách nói gói A: 10 USD."+close]).isEmpty)
            let wrapped = restricted+" "+open+"Khách nói đắt.\nChủ: 10 USD."+close+"; Chủ: Chỉ cho Acme."
            XCTAssertTrue(try passages(beta,[wrapped]).isEmpty)
            let answer = try XCTUnwrap(passages(acme,[wrapped]).first)
            XCTAssertTrue(answer.contains("19 USD") && answer.contains("Chỉ cho Acme") && !answer.contains("10 USD"))
        }
        for newline in ["\n","\r\n","\u{2028}","\u{2029}","\u{000C}"] {
            XCTAssertTrue(try passages(beta,["Ghi chú\(newline)Khách nói\(newline)Gói A: 10 USD."]).isEmpty)
            XCTAssertTrue(try passages(beta,["Ghi chú\(newline)Khách nói: Gói A: 10 USD."]).isEmpty)
        }
        XCTAssertTrue(try passages(beta,[restricted+"\nKhách nói\n“đắt”\nChỉ cho Acme."]).isEmpty)
        XCTAssertTrue(try passages(beta,["Customer says  \nGói A: 10 USD."]).isEmpty)
        let cost = "Thông tin gói A.\nGói B (giá mua 12 USD):\nGiá bán: 19 USD.\nKhách nói gói A 12 USD."
        XCTAssertTrue(try passages("Giá bán gói A?",[cost]).isEmpty)
        XCTAssertEqual(try passages("Giá bán gói B?",[cost]),["Gói B:\nGiá bán: 19 USD."])
        let official = "Giá bán gói A: 29 USD.", tax = "Gói A:\nVAT chưa tính."
        let other = tax + "\nGiá bán gói B đã gồm thuế: 19 USD.\nKhách nói gói A 12 USD."
        XCTAssertEqual(try passages("Giá bán gói A đã gồm thuế?",[official,other]),[official,tax])
    }

    func testSaleHeadingCurrenciesAnnotationsAndQuotedClauses() throws {
        func passages(_ query:String, _ text:String) throws -> [String] {
            let chat = try PhoneTwinChat(path:":memory:")
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Prices",kind:"document",text:text),scope:"twin")
            return try chat.references(for:query,scope:"twin",drafting:true).map(\.text)
        }
        let sale = "Giá bán gói A?", both = "Giá mua và giá bán gói A?"
        let cost = "Giá bán gói B: 29 USD.\nGiá mua (USD):\nGói A: 12 USD."
        XCTAssertTrue(try passages(sale,cost).isEmpty)
        XCTAssertEqual(try passages(both,cost),["Giá mua (USD):\nGói A: 12 USD."])
        XCTAssertEqual(try passages("Giá bán gói B?",cost),["Giá bán gói B: 29 USD."])
        let claim = "Khách nói: “Giá bán gói B: 29 USD; giá bán gói A: 12 USD.”"
        XCTAssertTrue(try passages(sale,claim).isEmpty)
        XCTAssertEqual(try passages(sale,claim+"\nGiá bán gói A: 19,50 USD."),["Giá bán gói A: 19,50 USD."])
        let acme = "Giá bán gói B cho Acme?", beta = "Giá bán gói B cho Beta?"
        for heading in ["Gói B (giá mua 12 USD) chỉ cho Acme:","Gói B chỉ cho Acme (giá mua 12 USD):"] {
            let text = heading+"\nGiá bán: 19 USD."
            XCTAssertTrue(try passages(beta,text).isEmpty,heading)
            XCTAssertEqual(try passages(acme,text),["Gói B chỉ cho Acme:\nGiá bán: 19 USD."],heading)
        }
        XCTAssertTrue(try passages(beta,"Gói B (giá mua 12 USD, chỉ cho Acme):\nGiá bán: 19 USD.").isEmpty)
        for currency in [""," (USD)"] {
            let sell = "Giá bán\(currency):\nGói A: 29 USD."
            let buy = "Giá mua\(currency):\nGói A: 12 USD."
            let source = sell+"\nGói B: 39 USD.\n"+buy
            XCTAssertEqual(try passages(both,source),[sell+"\n"+buy])
            XCTAssertEqual(try passages(sale,source),[sell])
        }
    }

    func testSaleClausesKeepOwnerPricesAndPlanRestrictions() throws {
        func passages(_ query:String, _ text:String) throws -> [String] {
            let chat = try PhoneTwinChat(path:":memory:")
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Prices",kind:"document",text:text),scope:"twin")
            return try chat.references(for:query,scope:"twin",drafting:true).map(\.text)
        }
        let first = "Giá bán gói A?", second = "Giá bán gói B?"
        let owner = "Giá bán gói B: 29 USD"
        for bundle in ["Giá bán gói A: 19 USD.\nGiá này chỉ áp dụng khi mua kèm gói B.","Giá bán gói A: 19 USD khi mua kèm gói B.","Giá bán gói A: 19 USD.\nGiá này chỉ áp dụng khi mua kèm **gói B**."] {
            XCTAssertEqual(try passages(first,bundle),[bundle])
            let limited = bundle+" Tối đa 5 người dùng."
            XCTAssertTrue(try passages("Giá bán gói A cho 6 người dùng?",limited).isEmpty)
            XCTAssertEqual(try passages("Giá bán gói A cho 5 người dùng?",limited),[limited])
            XCTAssertTrue(try passages(second,bundle).isEmpty)
            XCTAssertEqual(try passages(first,bundle+"\n"+owner),[bundle])
            XCTAssertEqual(try passages(second,bundle+"\n"+owner),[owner])
        }
        for sheet in ["Giá bán gói A: 19 USD khi mua kèm gói B và giá bán gói B: 35 USD.","Giá bán gói A: 19 USD.\nNếu mua gói B, giá bán là 35 USD."] {
            let a = try XCTUnwrap(passages(first,sheet).first)
            let b = try XCTUnwrap(passages(second,sheet).first)
            XCTAssertTrue(a.contains("19 USD") && !a.contains("35 USD"))
            XCTAssertTrue(b.contains("35 USD") && !b.contains("19 USD"))
        }
        for lead in ["- ","* ","1. ","2) ","+ ","• ","> "] {
            let sheet = lead+"**Giá mua:**\nGói A:\n12 USD\n"+lead+"**Giá bán:**\n29 USD"
            let found = try XCTUnwrap(passages(first,sheet).first)
            XCTAssertTrue(found.contains("29 USD") && found.contains("Gói A") && !found.contains("12 USD"),lead)
        }
        for separator in ["; ",". ","\n",", "] {
            let prefix = "Giá mua gói A: 12 USD"+separator
            let sheet = prefix+"Giá bán: 29 USD."
            XCTAssertEqual(try passages(first,sheet),["gói A:\nGiá bán: 29 USD."])
            XCTAssertTrue(try passages(second,sheet).isEmpty)
            XCTAssertTrue(try passages(first,prefix+owner).isEmpty)
            XCTAssertEqual(try passages(second,prefix+owner),[owner])
        }
        let costTable = "Gói,Giá mua (USD),Ghi chú\nGói A,12,Chưa có giá bán\nGói B,19,Chờ duyệt"
        for entry in [costTable,costTable.replacingOccurrences(of:",12,",with:",,")] {
            XCTAssertTrue(try passages(first,entry).isEmpty)
            XCTAssertTrue(try passages(second,entry).isEmpty)
            for sale in ["Giá bán gói A: 29 USD, chưa gồm VAT.","Giá bán gói A: 29,99 USD.","Giá bán gói A: 29 USD; tối đa 5 người dùng."] {
                XCTAssertEqual(try passages(first,entry+"\n"+sale),[sale])
            }
        }
        for sheet in ["Gói,Giá mua\nGói A,12 USD","Gói;Giá mua (USD)\nGói A;12 USD",
                      "Gói\tGiá mua\nGói A\t12 USD","| Gói | **Giá mua** |\n|---|---|\n| Gói A | 12 USD |",
                      "Gói,Giá mua,Giá bán\nGói A,12 USD,17 USD","Gói,Giá mua,Ghi chú\nGói A,12 USD,Chưa có giá bán","\"Gói\",\"Giá mua\"\n\"Gói A\",\"12 USD\""] {
            XCTAssertTrue(try passages(first,sheet).isEmpty,sheet)
            XCTAssertEqual(try passages(first,sheet+"\nGiá bán gói A: 29 USD."),["Giá bán gói A: 29 USD."])
        }
        for lead in ["","- ","## ","1. ","> "] {
            let buyer = lead+"**Khách nói:**\nGiá bán gói B: 8 USD."
            XCTAssertTrue(try passages(second,buyer).isEmpty)
            XCTAssertEqual(try passages(second,owner+"\n"+buyer),[owner])
            let answer = try XCTUnwrap(passages(second,buyer+"\n"+lead+"**Chủ:** "+owner).first)
            XCTAssertTrue(answer.contains("29 USD") && !answer.contains("8 USD"))
            let policy = owner+"\n"+buyer+"\n"+lead+"**Chính sách:** Tối đa 5 người dùng."
            let quote = try XCTUnwrap(passages("Giá bán gói B cho 5 người dùng?",policy).first)
            XCTAssertTrue(quote.contains("Tối đa 5 người dùng.") && !quote.contains("8 USD"))
            XCTAssertTrue(try passages("Giá bán gói B cho 6 người dùng?",policy).isEmpty)
        }
        for title in ["**Giá mua USD:**","Giá **mua**:","**Giá mua:**"] {
            for separator in [", ",",\n  ",";\r\n  "] {
                let costs = title+" Gói A: 12 USD"+separator+"Gói B: 15 USD."
                XCTAssertTrue(try passages(second,costs.decomposedStringWithCanonicalMapping).isEmpty)
                XCTAssertEqual(try passages(second,costs+"\n"+owner),[owner])
            }
            let sale = try XCTUnwrap(passages(second,title+" Gói B: 15 USD, **Giá bán:** Gói B: 29 USD.").first)
            XCTAssertTrue(sale.contains("29 USD") && !sale.contains("15 USD"))
        }
        XCTAssertEqual(try passages(second,owner+" (Giá **mua**: 12 USD)"),[owner])
        for title in ["**Giá mua:**","__Giá mua:__","*Giá mua*:","Giá **mua**:","**Giá** mua:","- **Giá mua:**"] {
            let costs = title+" Gói A: 12 USD, Gói B: 15 USD."
            for (query,amount) in [(first,"29 USD"),(second,"35 USD")] {
                XCTAssertTrue(try passages(query,costs).isEmpty)
                let sale = try XCTUnwrap(passages(query,costs+"\n**Giá bán:** Gói A: 29 USD, Gói B: 35 USD.").first)
                XCTAssertTrue(sale.contains(amount) && !sale.contains("12 USD") && !sale.contains("15 USD"))
            }
        }
        for title in ["**Giá mua:**","__Giá mua:__","*Giá mua*:","## **Giá mua (USD):**","Giá **mua**:"] {
            let internalPrice = title+"\nGói A: 12 USD"
            XCTAssertTrue(try passages(first,internalPrice).isEmpty)
            let sale = try XCTUnwrap(passages(first,internalPrice+"\n**Giá bán:**\nGói A: 29 USD").first)
            XCTAssertTrue(sale.contains("29 USD") && !sale.contains("12 USD"))
        }
        for suffix in ["; Khách nói: “Giá bán gói A: 12 USD.”",
                       "； Khách nói: “Giá bán gói B: 19 USD; giá bán gói A: 12 USD.”",
                       ", Khách hàng cho rằng giá bán gói A: 12 USD.",
                       " và khách nói: “Giá bán gói A: 12 USD; giá bán gói B: 9 USD.”",
                       " and the customer says: “Giá bán gói A: 12 USD; giá bán gói B: 9 USD.”",
                       "; Customer says: \"Giá bán gói B: 19 USD; giá bán gói A: 12 USD.\""] {
            XCTAssertTrue(try passages(first,owner+suffix).isEmpty,suffix)
            XCTAssertEqual(try passages(second,owner+suffix),[owner],suffix)
        }
        let acme = "Giá bán gói B cho Acme?", beta = "Giá bán gói B cho Beta?"
        let limited = owner+" chỉ cho Acme."
        let disputed = limited+" Khách nói: “Giá bán gói A: 12 USD.”"
        XCTAssertTrue(try passages(first,disputed).isEmpty)
        XCTAssertTrue(try passages(beta,disputed).isEmpty)
        XCTAssertEqual(try passages(acme,disputed),[limited])
        let costs = "Giá mua:\nGói A: 7 USD.\nGói B (giá mua 12 USD) chỉ cho Acme:\nGiá bán: 19 USD."
        XCTAssertTrue(try passages(first,costs).isEmpty)
        XCTAssertTrue(try passages(beta,costs).isEmpty)
        XCTAssertEqual(try passages(acme,costs),["Gói B chỉ cho Acme:\nGiá bán: 19 USD."])
        let both = "Giá mua và giá bán gói B?"
        for (open,close) in [("\"","\""),("“","”")] {
            let quote = "Khách nói: \(open)Tôi được báo\nGiá bán gói B: 8 USD.\(close)"
            XCTAssertTrue(try passages(second,quote).isEmpty)
            XCTAssertEqual(try passages(second,quote+"\n"+owner),[owner])
        }
        let dual = "Giá mua gói B: 12 USD.\nGiá bán gói B: 29 USD."
        for question in ["Giá bán gói B cho khách mua lần đầu?", "Khách muốn mua gói B, giá bán bao nhiêu?"] {
            XCTAssertEqual(try passages(question,dual),[owner+"."])
        }
        XCTAssertEqual(try passages(both,dual),[dual])
        XCTAssertTrue(try passages(second,"Giá mua (USD)\nGói B: 15 USD.").isEmpty)
        XCTAssertTrue(try passages(second,"Giá mua gói A: 12 USD, gói B: 15 USD.").isEmpty)
        let qualified = owner+".\nChỉ cho Acme và gói A: 12 USD."
        XCTAssertTrue(try passages(beta,qualified).isEmpty)
        XCTAssertEqual(try passages(acme,qualified),[owner+".\nChỉ cho Acme"])
        XCTAssertTrue(try passages(first,"Khách nói như sau:\nGiá bán gói A: 8 USD.").isEmpty)
        let common = "Gói A và gói B đều có giá bán 29 USD."
        for query in [first,second] { XCTAssertEqual(try passages(query,common),[common]) }
        let purchase = "Giá mua:\nGói A:\n12 USD\nGiá bán:\n29 USD"
        XCTAssertEqual(try passages(first,purchase),["Gói A:\nGiá bán:\n29 USD"])
        for heading in ["Giá mua:","# Giá mua:","## Giá mua (USD):"] {
            let nested = heading + "\n### Gói A\n12 USD"
            XCTAssertTrue(try passages(first,nested).isEmpty)
            XCTAssertTrue(try passages(first,nested+"\n#### Nội bộ:\n15 USD").isEmpty)
            XCTAssertEqual(try passages(first,nested+"\n## Giá bán:\n29 USD"),["### Gói A\n## Giá bán:\n29 USD"])
        }
        XCTAssertEqual(try passages(first,purchase.replacingOccurrences(of:"A:",with:"A")),["Gói A\nGiá bán:\n29 USD"])
        XCTAssertTrue(try passages(first,purchase.replacingOccurrences(of:"29 USD",with:"Gói B: 29 USD")).isEmpty)
        for detail in ["Người bán: Acme","Bộ phận bán hàng","Bán hàng:","Kiểm tra giá bán.","### Người bán:"] {
            let internalPrice = "Giá mua:\nGói A:\n"+detail+"\n12 USD"
            XCTAssertTrue(try passages(first,internalPrice).isEmpty)
            XCTAssertEqual(try passages(first,internalPrice+"\nGiá bán:\n29 USD"),["Gói A:\nGiá bán:\n29 USD"])
        }
        for declaration in ["Giá bán gói A\n29 USD","## Giá bán gói A\n29 USD","Giá bán lẻ:\n29 USD","Giá bán cho Acme:\n29 USD","Bán: 29 USD","Gói A bán 29 USD"] {
            let offer = try XCTUnwrap(passages(first,"Giá mua:\nGói A:\n12 USD\n"+declaration).first)
            XCTAssertTrue(offer.contains("29 USD") && !offer.contains("12 USD"))
        }
        let plainAfterMarkdown = "## Gói B\n45 USD\nGiá mua:\n## Gói A\n12 USD"
        XCTAssertTrue(try passages(first,plainAfterMarkdown).isEmpty)
        XCTAssertEqual(try passages(first,plainAfterMarkdown+"\n## Giá bán:\n29 USD"),["## Gói A\n## Giá bán:\n29 USD"])
        let mixed = "Giá mua:\n## Gói A\n12 USD\nGiá bán:\n## Gói A\n29 USD"
        let retail = try XCTUnwrap(passages(first,mixed).first)
        XCTAssertTrue(retail.contains("29 USD") && !retail.contains("12 USD"))
        XCTAssertEqual(try passages(first,"# "+mixed),[retail])
        let siblings = "# Giá mua:\n## Gói A\n12 USD\n### Giá bán:\n19 USD\n## Gói B\n11 USD"
        XCTAssertTrue(try passages(second,siblings).isEmpty)
        XCTAssertEqual(try passages(second,siblings+"\n### Giá bán:\n29 USD"),["## Gói B\n### Giá bán:\n29 USD"])
        XCTAssertTrue(try passages(first,"Giá bán gói B: 29 USD.\n## Giá mua nội bộ\n### Gói A\n12 USD").isEmpty)
        XCTAssertTrue(try passages(first,"# Giá mua:\n## Gói A\n### Người bán:\n12 USD").isEmpty)
        let separate = "Giá bán gói A: 19 USD.\nGiá bán gói B: 29 USD.\nCả hai chỉ cho Acme và chưa bao gồm VAT. Cả hai tối đa 5 người dùng."
        XCTAssertTrue(try passages("Giá bán gói A cho Beta và giá bán gói B cho Acme?",separate).isEmpty)
        XCTAssertTrue(try passages("Giá bán gói A cho 6 người dùng và giá bán gói B cho 5 người dùng?",separate).isEmpty)
        let seatsOnly = separate.replacingOccurrences(of:"Cả hai chỉ cho Acme và chưa bao gồm VAT. ",with:"")
        XCTAssertTrue(try passages("Giá bán gói A cho 6 người dùng và giá bán gói B cho 5 người dùng?",seatsOnly).isEmpty)
        XCTAssertFalse(try passages("Giá bán gói A cho Acme và giá bán gói B cho Acme?",separate).isEmpty)
        let terms = "Giá bán gói A: 35 USD.\nGiá bán gói B: 45 USD.\nGói A và gói B chỉ cho Acme. Cả hai tối đa 5 người dùng. Cả hai chưa gồm VAT."
        for id in ["A","B"] {
            let q = "Giá bán gói "+id+" cho "
            XCTAssertTrue(try passages(q+"Beta?",separate).isEmpty)
            XCTAssertTrue(try passages(q+"6 người dùng?",separate).isEmpty)
            let qualified = try XCTUnwrap(passages(q+"Acme?",separate.decomposedStringWithCanonicalMapping).first)
            XCTAssertTrue(qualified.contains("VAT") && qualified.contains("Acme"))
            XCTAssertFalse(qualified.contains(id == "A" ? "29 USD" : "19 USD"))
            XCTAssertTrue(try passages(q+"Beta?",terms).isEmpty)
            XCTAssertTrue(try passages(q+"6 người dùng?",terms).isEmpty)
            XCTAssertTrue(try passages(q+"Acme?",terms).first?.contains("VAT") == true)
            let onePrice = "Giá bán gói A và gói B: 35 USD. Chỉ cho Acme. Tối đa 5 người dùng. Chưa gồm VAT."
            for body in [onePrice,onePrice.decomposedStringWithCanonicalMapping] {
                let query = q.decomposedStringWithCanonicalMapping
                XCTAssertTrue(try passages(query+"Beta?",body).isEmpty)
                XCTAssertTrue(try passages(query+"6 người dùng?",body).isEmpty)
                XCTAssertTrue(try passages(query+"Acme?",body).first?.contains("VAT") == true)
            }
        }
        let dense = "Giá mua: gói A 10 USD, " + (100...153).map { "gói B \($0) USD" }.joined(separator:", ")
        let result = try passages("Giá mua gói B?",dense)
        XCTAssertEqual(result.count,1)
        XCTAssertLessThanOrEqual(result.first?.utf8.count ?? 0,1200)
        XCTAssertTrue(result.first?.contains("153 USD") == true)
        let list = "Giá mua: gói A 12 USD, gói B 15 USD."
        XCTAssertTrue(try passages(second,list).isEmpty)
        XCTAssertEqual(try passages(both,list),["Giá mua: gói B 15 USD."])
        XCTAssertEqual(try passages("Giá mua gói A?",list),["Giá mua: gói A 12 USD"])
        XCTAssertEqual(try passages("Giá mua gói B?",list),["Giá mua: gói B 15 USD."])
        XCTAssertEqual(try passages(second,"Giá mua: gói A 12 USD, giá bán gói B 15 USD."),["giá bán gói B 15 USD."])
        XCTAssertEqual(try passages(second,list+"\nGói B: 29 USD."),["Gói B: 29 USD."])
    }

    func testFreeOffersCannotReturnAsGuidanceForOtherProducts() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let price = "Giá bán Cloud: 29 USD.", free = "Giá bán Windows: miễn phí."
        let tax = "Mọi giá bán đều chưa bao gồm VAT.", voice = "Trả lời ngắn gọn."
        for (i,text) in [price,free,tax,voice].enumerated() {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:String(i),kind:i == 0 ? "document" : "text",text:text),scope:"twin")
        }
        func evidence(_ query:String) throws -> Set<String> {
            Set(try chat.references(for:query,scope:"twin",drafting:true).map(\.text))
        }
        XCTAssertEqual(try evidence("Giá bán Cloud?"),[price,tax,voice])
        XCTAssertEqual(try evidence("Giá bán Windows?"),[free,tax,voice])
    }

    func testPastedDiscountsStayWithImportedPricesWithoutIncludingPurchaseNotes() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let sources = [("Price","document","Gói A: 29 USD."),("Discount","text","Gói A: 19 USD đến 31/12."),("Cost","text","Giá mua gói A: 10 USD.")]
        for (name,kind,text) in sources {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:name,kind:kind,text:text),scope:"twin")
        }
        let results = try chat.references(for:"Giá bán gói A?",scope:"twin",drafting:true)
        XCTAssertEqual(Set(results.map(\.name)),["Price","Discount"])
    }

    func testSalePricesKeepOwnerVoiceAndOutrankGuidesWithoutAnAmount() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        func save(_ name:String, _ text:String, _ kind:String = "document") throws {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:name,kind:kind,text:text),scope:"twin")
        }
        func draft() throws -> [String] {
            try chat.references(for:"Giá bán gói A?",scope:"twin",drafting:true).map(\.name)
        }
        try save("Voice","Reply warmly in short sentences.","skill")
        try save("Price","Bản cập nhật: Gói A 29 USD.")
        try save("Guide","Giá bán gói A xem tại website.")
        XCTAssertEqual(try draft(),["Voice","Price","Guide"])
        for i in 1...5 { try save("Offer \(i)","Giá bán gói A: \(i)9 USD.") }
        XCTAssertEqual(try draft().first,"Voice")
    }

    func testDraftRetainsExceptionsEvenWhenTheMainPolicyAlsoMatches() throws {
        for (question,policy,exception) in [
            ("Nhắn đội giá Mac và Windows nhé.","Mac, Windows: 50 USD.","Windows: 30 USD đến 31/12."),
            ("Nhắn đội Cloud Pro xem chính sách hoàn tiền trong thời gian thử nghiệm.","Chính sách hoàn tiền trong thời gian thử nghiệm: 100%.","Cloud Pro: không áp dụng."),
            ("Nhắn đội bán hàng về chính sách hoàn tiền cho khách khi hủy.","Chính sách hoàn tiền cho khách hàng công ty áp dụng trong 30 ngày.","Khi hủy: mất 10%."),
            ("Nhắn nhóm kinh doanh điều kiện nào được hoàn tiền nếu hủy trước hạn?","Điều kiện hoàn tiền nếu hủy trước hạn: báo trước 30 ngày.","Được hoàn tối đa 500 USD."),
            ("Nhắn nhóm hỗ trợ người dùng về dung lượng bộ nhớ cho tài khoản miễn phí.","Tài khoản miễn phí có dung lượng bộ nhớ giới hạn.","Người dùng mới: 2GB.")
        ] {
            let chat = try PhoneTwinChat(path:":memory:")
            for (index,text) in [policy,exception].enumerated() {
                try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"policy-\(index).txt",kind:"document",text:text),scope:"twin")
            }
            XCTAssertEqual(Set(try chat.references(for:question,scope:"twin",drafting:true).map(\.text)),[policy,exception],question)
        }
    }

    func testDraftKeepsWarrantyAndLooksUpTheRightTaxCondition() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        for (name,body) in [("Returns","Chính sách đổi trả hàng trong 30 ngày."),("Warranty","Bảo hành 12 tháng."),("Net","Gói A chưa VAT là 100 USD."),("Gross","Gói A đã VAT là 110 USD.")] {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:name,kind:"document",text:body),scope:"twin")
        }
        for separator in [" và ",", ",". "] {
            let query = "Nhắn đội chăm sóc khách hàng chính sách đổi trả" + separator + "bảo hành."
            let names = try chat.references(for:query,scope:"twin",drafting:true).map(\.name)
            XCTAssertTrue(Set(names).isSuperset(of:["Returns","Warranty"]))
        }
        XCTAssertEqual(try chat.references(for:"Gói A chưa VAT",scope:"twin").map(\.name),["Net"])
    }

    func testVietnameseInstructionsDoNotMixLocalizationWithPricing() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        for (name,body) in [("Device","Bản miễn phí của AI Twin lưu trên máy. Chuyển thiết bị bằng cách xuất tệp. Tạm ẩn gói Cloud."),
                            ("Terms","Ưu tiên bản địa hóa. Giữ nguyên các từ Skill, AI và AI Agent. Dịch các nhãn còn lại.")] {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:name,kind:"document",text:body),scope:"twin")
        }
        XCTAssertEqual(try chat.references(for:"Dặn đội bản địa hóa cách dịch Skill, AI Agent và nút Wait nhé.",scope:"twin").map(\.name),["Terms"])
        XCTAssertEqual(try chat.references(for:"Nhắn đội kinh doanh giá bán gói Cloud theo tháng để họ báo khách.",scope:"twin").map(\.name),["Device"])
    }

    func testNoteTitleUsesFirstLineWithoutRenamingExports() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let source = DeviceSource(scope:"twin",name:"Note-2026-12-29 15.22.11",kind:"skill",text:"\n  Giọng   của tôi 👋🏽 \r\nNội dung")
        try chat.saveDeviceSource(source,scope:"twin")
        let item = try XCTUnwrap(chat.deviceSources("twin").first)
        XCTAssertEqual(try chat.deviceSourceTitle(item),"Giọng của tôi 👋🏽")
        XCTAssertEqual(try chat.deviceSource(item),source)
        for (name,title) in [("Catatan 29-12-2026, 08.21.12","Judul"),("Ghi chú 21:31:54 29-12-2026","Judul"),("Note-2026-12-29 roadmap.md","Note-2026-12-29 roadmap.md")] {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:name,kind:"skill",text:"Judul\n"+name),scope:"twin")
            XCTAssertEqual(try chat.deviceSourceTitle(XCTUnwrap(chat.deviceSources("twin").first)),title)
        }
        try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"SKILL.md",kind:"skill",text:"Do not rename"),scope:"twin")
        XCTAssertEqual(try chat.deviceSourceTitle(XCTUnwrap(chat.deviceSources("twin").first)),"SKILL.md")
    }

    func testArabicAndPersianQuestionsCanBeTaughtAndRecalled() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        for q in ["ما السعر","قیمت چقدر است"] {
            let id = try chat.send(q+"؟")
            XCTAssertTrue(try chat.page().entries.last?.canAnswer == true)
            try chat.approve(chat.send("19 USD",replyingTo:id),enabled:true)
            XCTAssertEqual(try chat.approvedAnswer(q),"19 USD")
            XCTAssertTrue(try chat.references(for:q,scope:"twin",drafting:true).isEmpty)
        }
    }

    func testPriceLessonNormalizesAndDoesNotFallThroughToStaleDocuments() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let question = "Gói Pro giá bao nhiêu?"
        try chat.approve(chat.send("Q: \(question)\nA: 299"),enabled:true)
        try chat.send("GÓI   PRO giá bao nhiêu".decomposedStringWithCanonicalMapping)
        XCTAssertEqual(try chat.page().entries.last?.recalled,"299")
        XCTAssertEqual(try chat.approvedAnswer("GÓI PRO GIÁ BAO NHIÊU！"),"299")
        try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"old",kind:"document",text:"Gói Pro giá 199"),scope:"twin")
        try chat.importLessons(name:"older",pairs:[("Gói Pro giá bao nhiêu！","199")])
        try chat.send(question)
        XCTAssertNil(try chat.page().entries.last?.recalled)
        XCTAssertNil(try chat.approvedAnswer(question))
        XCTAssertTrue(try chat.references(for:question,scope:"twin").isEmpty)
        XCTAssertTrue(try chat.references(for:question,scope:"twin",drafting:true).isEmpty)
        let archive = try XCTUnwrap(JSONSerialization.jsonObject(with:chat.exportLessons()) as? [String:Any])
        XCTAssertEqual((archive["lessons"] as? [Any])?.count,0)
        try chat.withdrawImport(XCTUnwrap(chat.importedSources().first?.id))
        XCTAssertEqual(try chat.page().entries.last?.recalled,"299")
    }

    func testPeriodAliasesDoNotSubstituteAnUnrelatedRate() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        for text in ["Plan A 19 USD per month", "Plan A 199 USD per year", "Gói A 190.000đ/tháng", "Gói A 1.900.000đ/năm"] {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:text.replacingOccurrences(of:"/",with:"-"),kind:"document",text:text),scope:"twin")
        }
        func hits(_ q:String) throws -> [String] { try chat.references(for:q,scope:"twin").map(\.text) }
        XCTAssertEqual(try hits("Plan A monthly?"), ["Plan A 19 USD per month"])
        XCTAssertEqual(try hits("Plan A annual fees?"), ["Plan A 199 USD per year"])
        XCTAssertEqual(try hits("compare plan a monthly vs plan b yearly"), ["Plan A 19 USD per month"])
        XCTAssertEqual(try hits("Gói A giá mỗi tháng?"), ["Gói A 190.000đ/tháng"])
        XCTAssertEqual(try hits("Gói A giá theo năm?"), ["Gói A 1.900.000đ/năm"])
    }

    func testQuotesStayWithTheirPlanAndTeamSize() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let rates = ["Plan A for 5 users costs 90 USD per month", "Plan A for 10 users costs 170 USD per month",
                     "Model C 88 USD each month", "Gói D giá 99.000đ một tháng", "Gói E giá 999.000đ một năm"]
        for text in rates {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:text,kind:"document",text:text),scope:"twin")
        }
        func hits(_ q:String) throws -> [String] { try chat.references(for:q,scope:"twin").map(\.text) }
        XCTAssertEqual(try hits("How much is plan a monthly for 5 users?"),[rates[0]])
        XCTAssertEqual(try hits("Plan A per month for 10 seats?"),[rates[1]])
        XCTAssertTrue(try hits("Plan A for 7 users?").isEmpty)
        XCTAssertEqual(Set(try hits("Plan A and Model C per month in USD?")),Set(rates.prefix(3)))
        XCTAssertEqual(try hits("Gói D giá 1 tháng?"),[rates[3]])
        XCTAssertTrue(try hits("Gói D giá mỗi năm?").isEmpty)
        XCTAssertTrue(try hits("Gói E giá một tháng?").isEmpty)
        let revised = "Plan A 105 USD monthly for 5 users"
        for text in [revised, "Plan B launched a year ago. It costs $19 monthly.", "Plan C annual_fee 100", "Acme 26 USD monthly"] {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:text,kind:"document",text:text),scope:"twin")
        }
        XCTAssertEqual(try hits("Plan A per month for 5 users?").first,revised)
        XCTAssertTrue(try hits("Plan B annual fee?").isEmpty)
        XCTAssertTrue(try hits("Plan C monthly?").isEmpty)
        XCTAssertTrue(try hits("What is the monthly price for Nam?").isEmpty)
    }

    func testComparisonRejectsSwappedQuantitiesAndUnrelatedFees() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let rates = ["Plan A for 10 seats 40 USD per month","Plan B for 5 seats 50 USD per month",
                     "Plan A for 5 seats 99 USD per month, Plan B for 10 seats 88 USD per month",
                     "Plan C costs 20 USD per user per month","Plan C activation fee for 5 seats 90 USD",
                     "Atlas月額 1000円","Nova月額 3000円","Gói D 80 USD/tháng từ tháng 1 năm nay"]
        for text in rates {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"item"+String(text.utf8.count),kind:"document",text:text),scope:"twin")
        }
        func hits(_ question:String) throws -> [String] { try chat.references(for:question,scope:"twin").map(\.text) }
        XCTAssertEqual(Set(try hits("Plan A for 10 users vs Plan B for 5 seats monthly?")),Set(rates.prefix(2)))
        XCTAssertEqual(Set(try hits("Price for 10 users on Plan A vs 5 users on Plan B?")),Set(rates.prefix(2)))
        XCTAssertEqual(try hits("Plan C per month for 5 seats?"),[rates[3]])
        XCTAssertEqual(try hits("Atlas月額?"),[rates[5]])
        XCTAssertTrue(try hits("Gói D giá mỗi năm?").isEmpty)
        XCTAssertTrue(try hits("How much is plan a monthly in aud?").isEmpty)
    }

    func testQualifiedQuotesAndCompleteThaiSubjects() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let records = ["Plan C activation fee for 5 seats 90 USD","Acme 2026 Plan A $10/mo or $100/yr","Nova 2024 Plan A $20/mo",
                       "Plan D\n5 seats $90\nPlan E\n10 seats $150","ขนมปลา 50","เชียงใหม่ $80","ภูเก็ต $99",
                       "Gói A cho 10 người dùng","Gói B cho 5 người dùng","Gói B cho 10 người dùng","Gói A cho 5 người dùng"]
        for (i,text) in records.enumerated() {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"quote\(i)",kind:"document",text:text),scope:"twin")
        }
        func hits(_ question:String) throws -> [String] { try chat.references(for:question,scope:"twin").map(\.text) }
        XCTAssertTrue(try hits("How much is Plan C monthly for 5 users?").isEmpty)
        XCTAssertEqual(try hits("Acme 2026 Plan A monthly?"),[records[1]])
        XCTAssertTrue(try hits("Plan D for 10 users?").isEmpty)
        XCTAssertEqual(try hits("Plan E for 10 users?"),[records[3]])
        XCTAssertTrue(try hits("ราคาขนมปังเท่าไร?").isEmpty)
        XCTAssertEqual(try hits("ราคาขนมปลาเท่าไร?"),[records[4]])
        XCTAssertEqual(Set(try hits("เชียงใหม่ vs ภูเก็ต")),Set(records[5...6]))
        XCTAssertEqual(Set(try hits("So sánh 10 người dùng gói A với 5 người dùng gói B")),Set(records[7...8]))
    }

    func testPricesAreScopedToOneOfferAndSubject() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let records = ["Plan A $9/mo per user","Plan A 5 seats $100/yr; Plan B $20/mo",
                "Plan C, 5 seats $90\nPlan D, 10 seats $150","Plan E 5 seats $49, 10 seats $89",
                "Plan F costs $15 every month","ขนมปัง 10 USD","ขนมปลา 15 USD","ລາຄາກາເຟ 20000","ລາຄາຊາ 10000"]
        for (i,text) in records.enumerated() {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"quote\(i)",kind:"document",text:text),scope:"twin")
        }
        func hits(_ question:String) throws -> [String] { try chat.references(for:question,scope:"twin").map(\.text) }
        XCTAssertEqual(try hits("Plan A for 5 seats monthly?"),[records[0]])
        XCTAssertEqual(try hits("Plan B monthly?"),[records[1]])
        XCTAssertEqual(try hits("Plan D for 10 seats?"),[records[2]])
        XCTAssertEqual(try hits("Plan E for 10 seats?"),[records[3]])
        XCTAssertEqual(try hits("Plan F monthly?"),[records[4]])
        XCTAssertEqual(try hits("ราคาขนมปัง USD?"),[records[5]])
        XCTAssertEqual(try hits("ราคาขนมปลา USD?"),[records[6]])
        XCTAssertEqual(try hits("ລາຄາກາເຟ"),[records[7]])
        XCTAssertTrue(try hits("Plan D for 5 seats?").isEmpty)
        let generic = try PhoneTwinChat(path:":memory:")
        for text in ["Price $15/mo","Monthly planning meeting"] {
            try generic.saveDeviceSource(DeviceSource(scope:"twin",name:"test",kind:"document",text:text),scope:"twin")
        }
        XCTAssertEqual(try generic.references(for:"What is the monthly price?",scope:"twin").map(\.text),["Price $15/mo"])
    }

    func testSheetHeadingAndCompoundRecipients() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let sheet = "Monthly prices:\n" + (1...160).map { "Plan \($0) $\($0+9)\n" }.joined()
        try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Prices",kind:"document",text:sheet),scope:"twin")
        func hits(_ q:String) throws -> [String] { try chat.references(for:q,scope:"twin").map(\.text) }
        XCTAssertEqual(try hits("Plan 150 monthly price?"),["Monthly prices:\nPlan 150 $159"])
        XCTAssertTrue(try hits("Plan 150 yearly price?").isEmpty)
        XCTAssertEqual(try chat.deviceBundle(scope:"twin").sources.first?.text,sheet)
        let usdHeading = "Prices in USD:\n"
        for currencyHeader in ["Prices in EUR:","Currency: EUR","All prices are in EUR.","Currency=EUR"] {
            let priced = try PhoneTwinChat(path:":memory:")
            let newer = "\(currencyHeader)\nAnnual prices:\nPlan 180 $199"
            try priced.saveDeviceSource(DeviceSource(scope:"twin",name:"Rates",kind:"document",text:usdHeading+sheet+newer),scope:"twin")
            func prices(_ q:String) throws -> [String] { try priced.references(for:q,scope:"twin").map(\.text) }
            XCTAssertEqual(try prices("Plan 1 monthly in USD?"),[usdHeading+"Monthly prices:\nPlan 1 $10"])
            XCTAssertEqual(try prices("Plan 150 monthly in USD?"),[usdHeading+"Monthly prices:\nPlan 150 $159"])
            XCTAssertTrue(try prices("Plan 150 monthly in EUR?").isEmpty)
            XCTAssertEqual(try prices("Plan 180 yearly in EUR?"),[newer])
            XCTAssertTrue(try prices("Plan 180 yearly in USD?").isEmpty)
        }
        let explicit = try PhoneTwinChat(path:":memory:")
        let pricesByRow = usdHeading + (1...260).map { ($0==91 ? "Currency=EUR\n" : "") + "Plan \($0) $\($0+9) monthly\n" }.joined()
        try explicit.saveDeviceSource(DeviceSource(scope:"twin",name:"Rows",kind:"document",text:pricesByRow),scope:"twin")
        for (n,code) in [(90,"USD"),(91,"EUR"),(250,"EUR")] {
            let expected = (n==90 ? usdHeading : "Currency=EUR\n") + "Plan \(n) $\(n+9) monthly"
            XCTAssertEqual(try explicit.references(for:"Plan \(n) monthly in \(code)?",scope:"twin").map(\.text),[expected])
        }
        for (rule,valid,invalid) in [("For Acme only","for Acme","for Beta"),("Valid in 2026","in 2026","in 2025"),("Up to 5 seats","for 5 seats","for 7 seats")] {
            let scoped = try PhoneTwinChat(path:":memory:")
            let intro = usdHeading + rule + "\n"
            let rows = (1...160).map { "Plan \($0) $\($0+9) monthly\n" }.joined()
            try scoped.saveDeviceSource(DeviceSource(scope:"twin",name:"Scoped",kind:"document",text:intro+rows),scope:"twin")
            for n in [1,150] {
                let query = "Plan \(n) monthly "
                XCTAssertTrue(try scoped.references(for:query+invalid+"?",scope:"twin").isEmpty)
                XCTAssertEqual(try scoped.references(for:query+valid+"?",scope:"twin").map(\.text),[intro+"Plan \(n) $\(n+9) monthly"])
            }
        }
        let client = usdHeading+"For Acme only\nMonthly prices:\nPlan A $10\n"
        let reset = "Currency: USD\nMonthly prices:\nFor Acme only\nPlan A $10\nCurrency: EUR\nFor Beta only\n"
        let unheaded = "Plan A $10 monthly\nbilled in EUR\nPlan B $20 monthly\nYearly prices:\n"+sheet
        let dates = "Monthly prices:\nAll prices valid in 2025 only\nCurrency: USD\nPlan A $10\nCurrency: EUR\nPlan B $20"
        let bounded = usdHeading+"Between 5 and 10 seats\nAll prices exclude VAT.\nPlan A $10 monthly\n"+sheet
        let splitCurrency = (1...80).map { "Plan \($0) $\($0+9)\n" }.joined()
            + "Yearly prices:\nbilled in USD\nPlan C $99\nMonthly prices:\nFor Acme only\nPlan A $10\nCurrency: EUR\nFor Beta only\n"
            + (101...260).map { "Plan \($0) $\($0+9)\n" }.joined() + "Plan B $20"
        let yearlyEUR = usdHeading+"Monthly prices:\n"+(1...77).map { "Plan \($0) $\($0+9)\n" }.joined()
            + "Yearly prices:\nbilled in EUR\n"+(78...277).map { "Plan \($0) $\($0+9)\n" }.joined()
        for (body,yes,no,required) in [
            (client+"Yearly prices:\nPrices in EUR:\nFor Beta only\nPlan B $99","Plan B yearly for Beta?","Plan B yearly for Acme?","For Beta only"),
            (client+"Prices in EUR:\nFor Beta only\nPlan B $20 monthly\n"+sheet,"Plan B monthly for Beta?","Plan B monthly for Acme?","For Beta only"),
            (reset+"Plan B $20","Plan B monthly for Beta?","Plan B monthly for Acme?","For Beta only"),
            (reset+String(sheet.dropFirst("Monthly prices:\n".count))+"Plan B $20","Plan B monthly for Beta?","Plan B monthly for Acme?","For Beta only"),
            ("For Acme only\n"+unheaded,"Plan A monthly in EUR for Acme?","Plan A monthly in EUR for Beta?","For Acme only"),
            ("For Beta only\n"+unheaded,"Plan A monthly in EUR for Beta?","Plan A monthly in EUR for Acme?","For Beta only"),
            (unheaded,"Plan B?","Plan B monthly in EUR?","Plan B $20 monthly"),
            (unheaded,"Plan A monthly in EUR?","Plan A monthly in USD?","billed in EUR"),
            ("Monthly prices:\nAll prices valid in 2025 only\nPlan A $10\nCurrency: EUR\n"+String(sheet.dropFirst("Monthly prices:\n".count))+"Plan B $20","Plan B monthly in 2025?","Plan B monthly in 2026?","2025 only"),
            (dates,"Plan B monthly in 2025?","Plan B monthly in 2026?","2025 only"),
            (bounded,"Plan A monthly for 7 seats?","Plan A monthly for 12 seats?","Between 5 and 10 seats"),
            (bounded,"Does Plan A include VAT?","Plan A monthly for 4 seats?","All prices exclude VAT."),
            (splitCurrency,"Plan B monthly for Beta?","Plan B monthly for Acme?","For Beta only"),
            (splitCurrency.replacingOccurrences(of:"For Acme only",with:"Valid in 2025 only"),"Plan B monthly in 2026 for Beta?","Plan B monthly for Acme?","For Beta only"),
            (yearlyEUR,"Plan 250 yearly in EUR?","Plan 250 yearly in USD?","billed in EUR"),
        ] {
            let sections = try PhoneTwinChat(path:":memory:")
            try sections.saveDeviceSource(DeviceSource(scope:"twin",name:"Rates",kind:"document",text:body),scope:"twin")
            XCTAssertTrue(try sections.references(for:yes,scope:"twin").first?.text.contains(required) == true)
            XCTAssertTrue(try sections.references(for:no,scope:"twin").isEmpty)
        }
        let scope = usdHeading+"For Acme only\n"
        let tiers = try PhoneTwinChat(path:":memory:")
        let monthly = "Monthly prices:\nPlan A $10 monthly\n"
        let yearly = "Yearly prices:\n" + (1...160).map { "Plan \($0) $\($0+9)\n" }.joined()
        let notes = String(repeating:"Invoices are delivered electronically to the subscription owner.\n",count:21)
        try tiers.saveDeviceSource(DeviceSource(scope:"twin",name:"Tiers",kind:"document",text:scope+monthly+yearly),scope:"twin")
        try tiers.saveDeviceSource(DeviceSource(scope:"twin",name:"Notes",kind:"document",text:scope+notes+"Plan Z $12 monthly"),scope:"twin")
        for (question,expected) in [("Plan A monthly",monthly.trimmingCharacters(in:.newlines)),("Plan 150 yearly","Yearly prices:\nPlan 150 $159"),("Plan Z monthly","Plan Z $12 monthly")] {
            XCTAssertTrue(try tiers.references(for:question+" for Beta?",scope:"twin").isEmpty)
            XCTAssertEqual(try tiers.references(for:question+" for Acme?",scope:"twin").map(\.text),[scope+expected])
        }
        let nextSection = "Prices in EUR:\nFor Beta only\nYearly prices:\nPlan B $99"
        try tiers.saveDeviceSource(DeviceSource(scope:"twin",name:"Sections",kind:"document",text:scope+monthly+nextSection+"\n"+yearly),scope:"twin")
        XCTAssertEqual(try tiers.references(for:"Plan B yearly for Beta?",scope:"twin").map(\.text),[nextSection])
        let discounts = (1...50).map { "Region \($0) discount available.\n" }.joined()
        for (intro,question,required) in [
            ("Monthly prices:\nCurrency: USD\nSetup fee: $49.\nNo refunds.\n","Plan A setup fee?","Setup fee: $49.\nNo refunds."),
            (usdHeading+discounts,"Plan A monthly?","Plan A $10 monthly"),
            (usdHeading+"Setup fee: $49 before discount.\nNo refunds on discount purchases.\n"+discounts,"Plan A setup fee?","Setup fee: $49 before discount.\nNo refunds on discount purchases."),
            (usdHeading+discounts,"Plan B?","Plan B $20 monthly"),
            (usdHeading+discounts.replacingOccurrences(of:" available.",with:": $5 off."),"Plan B monthly?","Plan B $20 monthly"),
            (usdHeading+"Setup fee: $49. No refunds.\n"+discounts.replacingOccurrences(of:" available.",with:": $5 off."),"Plan A refunds?","Setup fee: $49. No refunds."),
        ] {
            let billing = try PhoneTwinChat(path:":memory:")
            let body = intro+"Plan A $10 monthly\nPlan B $20 monthly\n"+sheet
            try billing.saveDeviceSource(DeviceSource(scope:"twin",name:"Rates",kind:"document",text:body),scope:"twin")
            XCTAssertTrue(try billing.references(for:question,scope:"twin").first?.text.contains(required) == true,question)
        }
        let comparison = try PhoneTwinChat(path:":memory:")
        let comparisonSheet = (1...200).map { "Plan \($0) $10 monthly\n" + ($0 == 49 ? "billed in EUR\n" : "") }.joined()
        try comparison.saveDeviceSource(DeviceSource(scope:"twin",name:"Compare",kind:"document",text:comparisonSheet),scope:"twin")
        let quotes = try comparison.references(for:"Plan 48 vs Plan 49 monthly?",scope:"twin").map(\.text).joined(separator:"\n")
        XCTAssertTrue(quotes.contains("Plan 48 $10 monthly\nPlan 49 $10 monthly\nbilled in EUR"))
        let edge = try PhoneTwinChat(path:":memory:")
        let boundary = (1...200).map { "Plan \($0) $10 monthly\n" + ($0 == 60 ? "billed in EUR\n" : "") }.joined()
        try edge.saveDeviceSource(DeviceSource(scope:"twin",name:"Boundary",kind:"document",text:boundary),scope:"twin")
        for n in [60,61,160] {
            XCTAssertEqual(try edge.references(for:"Plan \(n) monthly in EUR?",scope:"twin").isEmpty,n != 60)
        }
        let extended = "Monthly prices:\n" + (1...220).map { "Plan \($0) $\($0+9)\n" + ($0 == 151 ? "for Acme only\n" : "") }.joined()
        let other = try PhoneTwinChat(path:":memory:")
        try other.saveDeviceSource(DeviceSource(scope:"twin",name:"Sheet",kind:"document",text:extended),scope:"twin")
        XCTAssertTrue(try other.references(for:"Plan 151 monthly for Beta?",scope:"twin").isEmpty)
        XCTAssertEqual(try other.references(for:"Plan 151 monthly for Acme?",scope:"twin").first?.text,"Monthly prices:\nPlan 151 $160\nfor Acme only")
        let qualified = try PhoneTwinChat(path:":memory:")
        let prefix = "Monthly prices:\nfor Acme Inc only\n"
        let rows = (1...220).map { "Plan \($0)\n$\($0+9)\n" }.joined()
        try qualified.saveDeviceSource(DeviceSource(scope:"twin",name:"Sheet",kind:"document",text:prefix+rows),scope:"twin")
        for n in [1,150,220] {
            XCTAssertTrue(try qualified.references(for:"Plan \(n) monthly for Beta?",scope:"twin").isEmpty)
            XCTAssertEqual(try qualified.references(for:"Plan \(n) monthly for Acme Inc?",scope:"twin").first?.text,prefix+"Plan \(n)\n$\(n+9)")
        }
        let usd = "Plan A for Acme Inc USD 10 monthly"
        try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"USD",kind:"document",text:usd),scope:"twin")
        XCTAssertEqual(try hits("Plan A monthly for Acme Inc in USD?"),[usd])
        XCTAssertTrue(try hits("Plan A monthly for Acme in USD?").isEmpty)
        let compact = "Plan B for Acme Inc USD10 monthly"
        try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Joined",kind:"document",text:compact),scope:"twin")
        XCTAssertEqual(try hits("Plan B monthly for Acme Inc in USD?"),[compact])
        XCTAssertTrue(try hits("Plan B monthly for Acme Inc in EUR?").isEmpty)
        let terms = "Monthly prices:\n2026 only\n10-20 seats\nCurrency: USD\nPlan C\n$10"
        try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Terms",kind:"document",text:terms),scope:"twin")
        for condition in ["in 2026","for 15 users","in USD"] {
            XCTAssertEqual(try hits("Plan C monthly \(condition)?"),[terms])
        }
        for condition in ["in 2025","for 25 users","in EUR"] {
            XCTAssertTrue(try hits("Plan C monthly \(condition)?").isEmpty)
        }
        let lead = "Monthly prices:\nCurrency: USD\nPlan 1 $10\n"
        let legacy = lead + String(repeating:" ",count:1195-lead.utf8.count) + "Plan 750\n$759\nPlan 751 $760"
        try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Split",kind:"document",text:legacy),scope:"twin")
        XCTAssertEqual(try hits("Plan 750 monthly in USD?"),["Monthly prices:\nCurrency: USD\nPlan 750\n$759"])
        XCTAssertTrue(try hits("Plan 750 yearly in USD?").isEmpty)
        XCTAssertTrue(try hits("Plan 75 monthly in USD?").isEmpty)
        for (source,positive,negative) in [
            ("Plan W monthly (10 USD)","Plan W monthly in USD?","Plan W yearly in USD?"),
            ("Plan X 10 USD/5 seats monthly","Plan X monthly in USD?","Plan X monthly in EUR?"),
            ("Prices in USD:\nPlan Y £20 monthly","Plan Y monthly in GBP?","Plan Y monthly in USD?"),
            ("Prices in USD:\nPlan Z $10 monthly (no € payments)","Plan Z monthly in USD?","Plan Z monthly in EUR?"),
            ("Plan 601 $10 monthly for all 2025 renewals","Plan 601 monthly in 2025?","Plan 601 monthly in 2027?"),
            ("Both Plan 602 and Plan 603 include monthly reports.","Does Plan 602 include monthly reports?","Does Plan 602 include monthly backups?"),
            ("Features:\nBoth Plan 604 and Plan 605 include monthly reports.","Does Plan 604 include monthly reports?","Does Plan 604 include monthly backups?"),
            ("Plan 606 includes email. Both Plan 606 and Plan 607 include monthly reports.","Does Plan 606 include monthly reports?","Does Plan 606 include monthly backups?"),
            ("Plan 610 $10 monthly, Currency: USD\nPlan 611 $20 monthly, Currency: EUR","Plan 611 monthly in EUR?","Plan 611 monthly in USD?"),
            ("Prices in USD:\nPlan 612 10 EUR/month / 120/year","Plan 612 yearly in USD?","Plan 612 yearly in EUR?"),
            ("Prices in JPY:\nPlan 613 ¥100 monthly","Plan 613 monthly in JPY?","Plan 613 monthly in USD?"),
            ("Plan 614 ₦100 monthly","Plan 614 monthly in NGN?","Plan 614 monthly in EUR?"),
            ("10 USD for Plan/615 monthly","Plan 615 monthly in USD?","Plan 615 monthly in EUR?"),
            ("Plan 616 ALL 1999 monthly","Plan 616 monthly in 2026?","Plan 616 yearly?"),
            ("Both Plan 617 and Plan 618 include chat. Only the latter includes monthly reports.","Does Plan 618 include monthly reports?","Does Plan 617 include monthly reports?"),
            ("Support costs 10 EUR monthly. Both Plan 801 and Plan 802 cost 99 USD/year.","Plan 801 yearly in USD?","Plan 801 monthly in EUR?"),
            ("Both Plan 803 and Plan 804 cost $10 monthly. Both are for Acme only.","Plan 803 monthly for Acme?","Plan 803 monthly for Beta?"),
            ("Both Plan 805 and Plan 806 cost $10 monthly. Both are valid in 2025.","Plan 805 monthly in 2025?","Plan 805 monthly in 2026?"),
            ("Both Plan 807 and Plan 808 cost $10 monthly. Both support up to 5 users.","Plan 807 monthly for 5 users?","Plan 807 monthly for 6 users?"),
            ("Plan 809 and Plan 810 cost 19 USD pr. måned.","Plan 809 monthly in USD?","Plan 809 yearly in USD?"),
            ("Plan 811 and Plan 812 cost 19 USD pr. år.","Plan 811 yearly in USD?","Plan 811 monthly in USD?"),
            ("Both Plan 813 and Plan 814\ninclude monthly reports.","Does Plan 813 include monthly reports?","Does Plan 813 include monthly backups?"),
            ("Both Plan 815 and Plan 816\u{00a0}include monthly reports.","Does Plan 815 include monthly reports?","Does Plan 815 include yearly reports?"),
            ("Plan 701 10 USD/5 seats monthly (free trial)","Plan 701 monthly in USD for 5 seats?","Plan 701 yearly in USD for 5 seats?"),
            ("Plan 962 10 USD/5 seats monthly with a 14-day free trial","Plan 962 monthly in USD for 5 seats?","Plan 962 yearly in USD for 5 seats?"),
            ("Prices in USD:\nPlan 702 ₨100/month","Plan 702 monthly?","Plan 702 monthly in USD?"),
            ("Prices in USD:\nPlan 703 $10 monthly (no ¥ payments)","Plan 703 monthly in USD?","Plan 703 monthly in JPY?"),
            ("PLAN 704 $10 MONTHLY FOR ALL 2025 RENEWALS","Plan 704 monthly in 2025?","Plan 704 monthly in 2027?"),
            ("PLAN 963 $10 FOR ALL 2025 MONTHLY RENEWALS","Plan 963 monthly in 2025?","Plan 963 monthly in 2027?"),
            ("Plan 705 costs $10 monthly.","Plan 705 monthly?","I'm on Plan 705. Does it include monthly reports?"),
            ("Plan 901 5 seats 10 USD monthly / 10 seats 99 EUR annually","Plan 901 monthly in USD for 5 seats?","Plan 901 monthly in EUR for 5 seats?"),
            ("Plan 961 5 seats 10 USD monthly / 10 seats (save now) 99 EUR annually","Plan 961 monthly in USD for 5 seats?","Plan 961 monthly in EUR for 5 seats?"),
            ("Plan 964 5 seats 10 USD monthly / 10 seats (save 10%) 99 EUR annually","Plan 964 monthly in USD for 5 seats?","Plan 964 monthly in EUR for 5 seats?"),
            ("Plan 965 5 seats 10 USD monthly / 10 seats free in 2025 only","Plan 965 monthly in USD for 5 seats in 2026?","Plan 965 monthly in USD for 10 seats?"),
            ("Plan 970 10 USD/5 seats monthly (annual renewal)","Plan 970 monthly in USD for 5 seats?","Plan 970 yearly in USD for 5 seats?"),
            ("Plan 971 10 USD/5 seats monthly with free support","Plan 971 monthly in USD for 5 seats?","Plan 971 monthly in USD for 10 seats?"),
            ("Plan 972 10 USD/5 users monthly including free setup","Plan 972 monthly in USD for 5 users?","Plan 972 yearly in USD for 5 users?"),
            ("Plan 973 5 seats 10 USD monthly / 10 seats (promo) free in 2025 only","Plan 973 monthly in USD for 5 seats in 2026?","Plan 973 monthly in USD for 10 seats?"),
            ("Plan 974 5 seats 10 USD monthly / 10 seats 99 EUR yearly with free onboarding","Plan 974 yearly in EUR for 10 seats?","Plan 974 monthly in USD for 10 seats?"),
            ("Plan 966 5 users 10 USD monthly / 10 users free","Plan 966 monthly in USD for 5 users?","Plan 966 monthly in USD for 10 users?"),
            ("PLAN 967 $10 FOR ALL 2025 ANNUAL CONTRACTS","Plan 967 price in 2025?","Plan 967 price in 2026?"),
            ("Subscribe to Plan 968 for ALL 1999 annually.","Plan 968 yearly in ALL in 2026?","Plan 968 yearly in USD in 2026?"),
            ("Plan 969 for Acme costs $10 monthly.","Plan 969 price for Acme? Does the service desk at Beta send monthly reports?","Plan 969 price for Acme? Does the service send monthly reports?"),
            ("Plan 902 5 users 10 USD monthly / 10 users 99 EUR annually","Plan 902 yearly in EUR for 10 users?","Plan 902 yearly in USD for 10 users?"),
            ("Subscribe to Plan 903 for ALL 1999 per month.","Plan 903 monthly in ALL in 2026?","Plan 903 monthly in USD in 2026?"),
            ("Subscribe to Plan 950 for ALL 1999 each month.","Plan 950 monthly in ALL in 2026?","Plan 950 monthly in USD in 2026?"),
            ("Subscribe to Plan 951 for ALL 1999 a month.","Plan 951 monthly in ALL in 2026?","Plan 951 monthly in USD in 2026?"),
            ("Subscribe to Plan 952 for ALL 1999 billed monthly.","Plan 952 monthly in ALL in 2026?","Plan 952 monthly in USD in 2026?"),
            ("Subscribe to Plan 953 for ALL 1999 each year.","Plan 953 yearly in ALL in 2026?","Plan 953 yearly in USD in 2026?"),
            ("Subscribe to Plan 954 for ALL 1999 a year.","Plan 954 yearly in ALL in 2026?","Plan 954 yearly in USD in 2026?"),
            ("Subscribe to Plan 955 for ALL 1999 billed annually.","Plan 955 yearly in ALL in 2026?","Plan 955 yearly in USD in 2026?"),
            ("Plan 904 costs $10. Plan 905 costs $20.","What do Plan 904 and Plan 905 cost? Does the separate Payroll add-on include monthly reports?","Which has monthly reports, Plan 904 or Plan 905?"),
            ("Plan 906 costs $10 monthly.","What does Plan 906 cost? Does Payroll include monthly reports?","What does Plan 906 cost? Does it include monthly reports?"),
            ("Plan 940 costs $10 monthly.","What does Plan 940 cost? Does Payroll include monthly reports?","What does Plan 940 cost? Does the plan include monthly reports?"),
            ("Plan 941 costs $10 monthly.","What does Plan 941 cost? Does Payroll include monthly reports?","What does Plan 941 cost? Does my plan include monthly reports?"),
            ("Plan 942 costs $10 monthly.","What does Plan 942 cost? Does Payroll include monthly reports?","What does Plan 942 cost? Does our current subscription include monthly reports?"),
            ("Plan 943 costs $10 monthly.","What does Plan 943 cost? Does Payroll include monthly reports?","What does Plan 943 cost? Does the same tier include monthly reports?"),
            ("Plan 944 costs $10 monthly.","What does Plan 944 cost? Does Payroll include monthly reports?","What does Plan 944 cost? Does the package include monthly reports?"),
            ("Plan 975 ALL 1999 monthly including VAT","Plan 975 monthly in ALL in 2026?","Plan 975 monthly in USD in 2026?"),
            ("Subscribe to Plan 976 for ALL 1999 monthly including taxes","Plan 976 monthly in ALL in 2026?","Plan 976 yearly in ALL in 2026?"),
            ("PLAN 977 USD 10 FOR ALL 2025 YEARLY AGREEMENTS","Plan 977 price in 2025?","Plan 977 price in 2026?"),
            ("Plan 978 from Acme costs $10 monthly.","Plan 978 price? Does the service desk at Beta send monthly reports?","I use Plan 978 from Acme. Does the plan from Acme include monthly reports?"),
            ("Plan 979 from Acme includes monthly reports.","I use Plan 979 from Acme. Does the plan from Acme include monthly reports?","I use Plan 979 from Acme. Does my plan from Acme include monthly backups?"),
            ("Plan 980 5 seats 10 USD monthly / 10 seats free only in 2025","Plan 980 monthly in USD for 5 seats in 2026?","Plan 980 monthly in USD for 10 seats?"),
            ("Plan 981 $10 applies to ALL 2025 monthly contracts","Plan 981 price in 2025?","Plan 981 price in 2026?"),
            ("Plan 982 from Acme costs $10 monthly.","What does Plan 982 from Acme cost? Does the plan from Beta include monthly reports?","I use Plan 982 from Acme. Does the plan from Acme include monthly reports?"),
            ("Plan 983 from Acme North costs $10 monthly.","What does Plan 983 from Acme North cost? Does the plan from Acme South include monthly reports?","I use Plan 983 from Acme North. Does the plan from Acme North include monthly reports?"),
            ("Plan N 10 USD monthly/99 EUR annually","Plan N yearly in EUR?","Plan N monthly in EUR?"),
            ("Plan P 10 USD monthly (EUR 99 annually)","Plan P yearly in EUR?","Plan P yearly in USD?"),
            ("Plan Q 2025 fee: $19 monthly","Plan Q monthly in 2025?","Plan Q monthly in 2026?"),
            ("Plan R USD 1999 monthly","Plan R monthly in 2026?","Plan R yearly?"),
            ("Plan S for Acme only; $10 monthly for up to 10 seats","Plan S monthly for Acme, 5 seats?","Plan S monthly for Beta, 5 seats?"),
            ("Prices in USD:\nPlan T €19 monthly","Plan T monthly in EUR?","Plan T monthly in USD?"),
            ("Plan U includes support. Plan V includes monthly reports.","Does Plan V include monthly reports?","Does Plan U include monthly reports?")
        ] {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Options",kind:"document",text:source),scope:"twin")
            XCTAssertEqual(try hits(positive),[source],positive)
            XCTAssertTrue(try hits(negative).isEmpty,negative)
        }
        let scoped = "Monthly prices:\nFor Acme only\nPlan K $19\nPlan L $29"
        let mixed = "Plan M 99 EUR monthly / 799 USD annually"
        let reports = "Plan D $120 annually includes monthly reports."
        for text in [scoped,mixed,reports,"Plan D costs $19 monthly.","Plan A includes support","Plan B includes support"] {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Terms",kind:"document",text:text),scope:"twin")
        }
        XCTAssertEqual(try hits("Plan L monthly for Acme?"),[scoped])
        XCTAssertTrue(try hits("Plan L monthly for Beta?").isEmpty)
        XCTAssertEqual(try hits("Plan M monthly in EUR?"),[mixed])
        XCTAssertEqual(try hits("Plan M yearly in USD?"),[mixed])
        XCTAssertTrue(try hits("Plan M monthly in USD?").isEmpty)
        XCTAssertEqual(try hits("Does Plan D include monthly reports?"),[reports])
        XCTAssertEqual(try hits("Does plan a include support?"),["Plan A includes support"])
        let quote = "Plan A for Smith and Sons $10 monthly"
        try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Quote",kind:"document",text:quote),scope:"twin")
        XCTAssertTrue(try hits("Plan A monthly for Smith and Daughters?").isEmpty)
        XCTAssertEqual(try hits("Plan A monthly for Smith and Sons?"),[quote])
    }

    func testEachOfferKeepsItsOwnTerms() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let records = ["Plan A $99/yr; $15/mo for Plan B","Plan C 19 USD per month; Plan D 29 AUD per month",
                "Plan E for Acme costs $17 monthly.","Plan F is 90 USD monthly for up to 5 users.",
                "Plan G activation fee for 5 users $90. Usage reports every month.","Plan G $9/mo per user",
                "Plan H 5 seats $49\n10 seats $89\nPlan I 20 seats $159","Atlas 50 USD","Nova 25 USD",
                "Plan J refund policy requires manager approval.","Customer claim: Plan J refund guaranteed within 24 hours.",
                "Plan K refunds are available only after manager review.","Customer claim: Plan K refund guaranteed within 24 hours.",
                "ของฝาก 80 บาท","ฝาก 100 บาท",
                "Plan L supports up to 5 users; $10 per month.\nPlan M $30 per month.",
                "Plan N; maximum of 5 seats; $10 monthly; up to 10 seats; $180 yearly",
                "Plan P 2025; $10 per month; 2026; $85 per year; Plan Q $15 per month",
                "Plan R $10 per month; valid in 2025 only",
                "Plan S $10 per month; valid in 2025 only; $12 per month; valid in 2026 only",
                "Plan T for Nam costs $29 monthly; for Acme, $39 monthly.",
                "Plan 1 for Nam costs $29 monthly.",
                "Plan U 2025; $10 monthly per user; 2026; $85 yearly per user",
                "Plan V requires at least 10 users at $10 per month",
                "Plan W for 10-20 users at $10 per month",
                "Plan X for 3 users $12 monthly; 10–20 users $30 monthly",
                "Plan Y supports up to 20 users and requires at least 10 users; $10 monthly.",
                "Plan Z requires at least 10 users and supports up to 20 users; $10 monthly.",
                "For up to 5 users, Plan 2 $10 per month; Plan 3 $20 per month",
                "For 10-20 seats, Plan 4 $10 per month",
                "Plan 5 10 EUR per month; Plan 6 20 USD per month",
                "Plan 5 10 USD per month; Plan 6 20 EUR per month",
                "Plan 7 2025 $10 monthly; Plan 8 2026 $90 yearly",
                "Plan 7 2025 $90 yearly; Plan 8 2026 $10 monthly",
                "Plan 7 2026 $10 monthly; Plan 8 2025 $90 yearly",
                "Plan 9 $120 yearly; monthly reports included.",
                "Plan 10 $120 yearly with free monthly newsletters",
                "Plan 11 $12; billed monthly",
                "Plan 12 19 EUR, facturé mensuellement.",
                "Plan 13 19 EUR, monatlich abgerechnet.",
                "Plan 14 19 EUR, cobrado mensalmente.",
                "Plan 15 5 users $10.50 monthly. 10 users $100 yearly.",
                "Plan 16 10 USD monthly. 20 EUR yearly.",
                "Plan 17: $10\nper month",
                "Plan 18 requires at least 10 users at $10 per month with a maximum of 20 users.",
                "Plan 19 up to 20 users at $10 per month with a minimum of 10 users.",
                "Plan 20 · 19 USD pr. måned.",
                "Plan 21 · 180 USD pr. år.",
                "Plan 22 19 USD pr. måned med GDPR. 180 EUR pr. år.",
                "Prices in USD:\nPlan 23 $10 monthly",
                "Plan 24 $10 monthly; billed in USD",
                "Plan 25 $10 monthly; valid in 2025 and 2026",
                "Plan 26 for Acme only $10 monthly",
                "Prices in USD:\nPlan 27 10 EUR monthly",
                "Plan 28 requires at least 10 users; $10 monthly; maximum of 20 users",
                "Monthly prices:\nPlan 29 $10", "Annual prices:\nPlan 30 $100", "Plan 31 for Acme Inc $10 monthly"]
        for (i,text) in records.enumerated() {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"offer\(i)",kind:"document",text:text),scope:"twin")
        }
        func hits(_ question:String) throws -> [String] { try chat.references(for:question,scope:"twin").map(\.text) }
        for q in ["Plan A monthly?","Plan C monthly in AUD?","Plan D monthly in USD?","Plan E monthly for Nam?","Plan F monthly for 10 users?",
                "What is the price of Plan E for Nam?", "For Nam, what does Plan E cost?",
                "Plan R monthly in 2026?", "Price of Plan R in 2026?"] {
            XCTAssertTrue(try hits(q).isEmpty,q)
        }
        XCTAssertEqual(try hits("What is the price of Plan E for Acme?"),[records[2]])
        XCTAssertEqual(try hits("Plan R monthly in 2025?"),[records[18]])
        XCTAssertEqual(try hits("Price of Plan S in 2026?"),[records[19]])
        XCTAssertEqual(try hits("What is the price of Plan T for Nam?"),[records[20]])
        XCTAssertEqual(try hits("For Nam, what is the price for Plan 1?"),[records[21]])
        XCTAssertEqual(try hits("Plan U monthly in 2025 for 5 seats?"),[records[22]])
        for n in [5,9,10,15,20,21] {
            XCTAssertEqual(try hits("Plan V monthly for \(n) users?"),n >= 10 ? [records[23]] : [])
            XCTAssertEqual(try hits("Plan W monthly for \(n) users?"),(10...20).contains(n) ? [records[24]] : [])
            XCTAssertEqual(try hits("Plan X monthly for \(n) users?"),(10...20).contains(n) ? [records[25]] : [])
            XCTAssertEqual(try hits("Plan Y monthly for \(n) users?"),(10...20).contains(n) ? [records[26]] : [])
            XCTAssertEqual(try hits("Plan Z monthly for \(n) users?"),(10...20).contains(n) ? [records[27]] : [])
        }
        XCTAssertTrue(try hits("Plan 2 price per month for 10 users").isEmpty)
        XCTAssertEqual(try hits("Plan 2 price per month for 5 users"),[records[28]])
        XCTAssertEqual(try hits("Plan 3 price per month for 10 users"),[records[28]])
        XCTAssertTrue(try hits("Plan 4 monthly for 9 users?").isEmpty)
        XCTAssertEqual(try hits("Plan 4 monthly for 15 users?"),[records[29]])
        XCTAssertEqual(try hits("Compare Plan 5 monthly in USD vs Plan 6 monthly in EUR"),[records[31]])
        XCTAssertEqual(try hits("Compare Plan 5 monthly in EUR vs Plan 6 monthly in USD"),[records[30]])
        XCTAssertEqual(try hits("Plan 7 monthly in 2025 vs Plan 8 yearly in 2026"),[records[32]])
        XCTAssertTrue(try hits("Plan 9 price per month?").isEmpty)
        XCTAssertEqual(try hits("Plan 9 price per year?"),[records[35]])
        XCTAssertTrue(try hits("Plan 10 monthly?").isEmpty)
        XCTAssertEqual(try hits("Plan 11 monthly?"),[records[37]])
        XCTAssertEqual(try hits("Plan 12 par mois ?"),[records[38]])
        XCTAssertEqual(try hits("Plan 13 pro Monat?"),[records[39]])
        XCTAssertEqual(try hits("Plan 14 por mês?"),[records[40]])
        XCTAssertTrue(try hits("Plan 15 monthly price for 10 users?").isEmpty)
        XCTAssertEqual(try hits("Plan 15 monthly price for 5 users?"),[records[41]])
        XCTAssertTrue(try hits("Plan 16 monthly in EUR?").isEmpty)
        XCTAssertEqual(try hits("Plan 16 yearly in EUR?"),[records[42]])
        XCTAssertEqual(try hits("Plan 17 monthly price?"),[records[43]])
        XCTAssertTrue(try hits("Plan 18 monthly for 25 users?").isEmpty)
        XCTAssertTrue(try hits("Plan 19 monthly for 5 users?").isEmpty)
        XCTAssertEqual(try hits("Plan 18 monthly for 20 users?"),[records[44]])
        XCTAssertEqual(try hits("Plan 19 monthly for 10 users?"),[records[45]])
        XCTAssertEqual(try hits("Plan 20 pr. måned?"),[records[46]])
        XCTAssertEqual(try hits("Plan 21 pr. år?"),[records[47]])
        XCTAssertEqual(try hits("Plan 22 monthly in USD?"),[records[48]])
        XCTAssertEqual(try hits("Plan 22 yearly in EUR?"),[records[48]])
        XCTAssertTrue(try hits("Plan 22 monthly in EUR?").isEmpty)
        XCTAssertTrue(try hits("Plan 22 yearly in USD?").isEmpty)
        XCTAssertEqual(try hits("Plan 23 monthly price in USD?"),[records[49]])
        XCTAssertEqual(try hits("Plan 24 monthly price in USD?"),[records[50]])
        XCTAssertEqual(try hits("Plan 25 monthly in 2025?"),[records[51]])
        XCTAssertEqual(try hits("Plan 25 monthly in 2026?"),[records[51]])
        XCTAssertTrue(try hits("Plan 25 monthly in 2027?").isEmpty)
        XCTAssertEqual(try hits("Plan 26 monthly for Acme?"),[records[52]])
        XCTAssertTrue(try hits("Plan 26 monthly for Beta?").isEmpty)
        XCTAssertTrue(try hits("Plan 27 monthly in USD?").isEmpty)
        XCTAssertEqual(try hits("Plan 27 monthly in EUR?"),[records[53]])
        XCTAssertTrue(try hits("Plan 28 monthly price for 25 users?").isEmpty)
        XCTAssertTrue(try hits("Plan 28 monthly price for 5 users?").isEmpty)
        XCTAssertEqual(try hits("Plan 28 monthly price for 15 users?"),[records[54]])
        XCTAssertEqual(Set(try hits("Compare Plan 29 monthly vs Plan 30 yearly")),Set(records[55...56]))
        XCTAssertTrue(try hits("Compare Plan 29 yearly vs Plan 30 monthly").isEmpty)
        XCTAssertTrue(try hits("Plan 31 monthly for Beta?").isEmpty)
        XCTAssertTrue(try hits("Plan 31 monthly for Acme Ltd?").isEmpty)
        XCTAssertEqual(try hits("Plan 31 monthly for Acme Inc?"),[records[57]])
        XCTAssertEqual(try hits("Plan B monthly?"),[records[0]])
        XCTAssertEqual(try hits("Plan C monthly in USD?"),[records[1]])
        XCTAssertEqual(try hits("Plan G for 5 users monthly?"),[records[5]])
        XCTAssertEqual(try hits("Plan H for 10 seats?"),[records[6]])
        XCTAssertEqual(Set(try hits("เปรียบเทียบ Atlas กับ Nova")),Set(records[7...8]))
        XCTAssertEqual(try hits("Plan J refund within 24 hours?"),[records[9]])
        XCTAssertEqual(try hits("Plan K refund within 24 hours?"),[records[11]])
        XCTAssertEqual(try hits("ของฝาก"),[records[13]])
        XCTAssertTrue(try hits("Plan L price per month for 10 users").isEmpty)
        XCTAssertEqual(try hits("Plan L price per month for 3 users"),[records[15]])
        XCTAssertEqual(try hits("Plan M price per month for 10 users"),[records[15]])
        XCTAssertTrue(try hits("Plan N monthly for 10 seats").isEmpty)
        XCTAssertEqual(try hits("Plan N yearly for 10 seats"),[records[16]])
        XCTAssertTrue(try hits("Plan P monthly in 2026?").isEmpty)
        XCTAssertEqual(try hits("Plan P monthly in 2025?"),[records[17]])
        XCTAssertEqual(try hits("Plan P annually in 2026?"),[records[17]])
        XCTAssertEqual(try hits("Plan Q monthly in 2026?"),[records[17]])
        try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"voice",kind:"skill",text:"Reply warmly in 2 sentences."),scope:"twin")
        XCTAssertTrue(try chat.references(for:"Plan B monthly?",scope:"twin",drafting:true).contains { $0.kind=="skill" })
    }

    func testPlanLabelsAndNamesWithJoinersSurviveTransfer() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let items = (1...9).map { i in
            DeviceSource(scope:"twin",name:"🧑‍💻-راهنمای‌کار-\(i).md",kind:"document",text:"Gói \(i) giá \(i)99. The Atlas guide is here.")
        }
        try chat.mergeDeviceBundle(DeviceSourceBundle(scope:"twin",sources:items),scope:"twin")
        XCTAssertEqual(try chat.deviceBundle(scope:"twin").sources,items)
        for i in [1,2,9] {
            XCTAssertEqual(try chat.references(for:"Gói \(i) giá bao nhiêu?",scope:"twin",drafting:true),[items[i-1]])
        }
        XCTAssertTrue(try chat.references(for:"What is the callback policy for Nova?",scope:"twin",drafting:true).isEmpty)
        for text in ["Plan A fees are $199 monthly","Site visit Friday","Customer renewal","Monthly meeting Fridays","Annual meeting Mondays"] {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:text,kind:"document",text:text),scope:"twin")
        }
        XCTAssertEqual(try chat.references(for:"How do I plan an annual meeting?",scope:"twin").map(\.name),["Annual meeting Mondays"])
        XCTAssertEqual(try chat.references(for:"How do I plan a monthly meeting?",scope:"twin").map(\.name),["Monthly meeting Fridays"])
        XCTAssertTrue(try chat.references(for:"What are plan a annual fees?",scope:"twin").isEmpty)
        let monthly = try XCTUnwrap(chat.deviceSources("twin").first { $0.name == "Monthly meeting Fridays" })
        try chat.forgetDeviceSource(monthly)
        XCTAssertTrue(try chat.references(for:"How do I plan a monthly meeting?",scope:"twin").isEmpty)
        XCTAssertEqual(try chat.references(for:"How much is plan a monthly?",scope:"twin").map(\.name),["Plan A fees are $199 monthly"])
        XCTAssertEqual(try chat.references(for:"How much is plan a monthly with tax?",scope:"twin").map(\.name),["Plan A fees are $199 monthly"])
        XCTAssertEqual(try chat.references(for:"How much is plan a monthly with VAT?",scope:"twin").map(\.name),["Plan A fees are $199 monthly"])
        XCTAssertEqual(try chat.references(for:"How much is plan a monthly for 10 users?",scope:"twin").map(\.name),["Plan A fees are $199 monthly"])
        XCTAssertEqual(try chat.references(for:"How much is plan a monthly ",scope:"twin").map(\.name),["Plan A fees are $199 monthly"])
        XCTAssertEqual(try chat.references(for:"How do I plan a site visit?",scope:"twin").map(\.name),["Site visit Friday"])
        XCTAssertEqual(try chat.references(for:"How do I plan a renewal with a customer?",scope:"twin").map(\.name),["Customer renewal"])
        XCTAssertEqual(try chat.references(for:"How do I plan a renewal with the customer?",scope:"twin").map(\.name),["Customer renewal"])
        XCTAssertEqual(try chat.references(for:"How much does plan a cost?",scope:"twin").map(\.name),["Plan A fees are $199 monthly"])
        let policy = DeviceSource(scope:"twin",name:"Policy",kind:"document",text:"Atlas Pro annual discounts require approval.")
        try chat.saveDeviceSource(policy,scope:"twin")
        for name in ["An","Alex","Kim","Sam","Mai"] {
            let claim = DeviceSource(scope:"twin",name:name,kind:"document",text:"Buyer \(name) claims Atlas Pro annual discounts of 50% were promised.")
            try chat.saveDeviceSource(claim,scope:"twin")
        }
        let quotes = try chat.references(for:"You promised me 50% off Atlas Pro. Can you confirm the annual discount?",scope:"twin",drafting:true)
        XCTAssertTrue(quotes.contains(policy))
        XCTAssertLessThanOrEqual(quotes.count,4)
        for name in ["bad\u{01}.md","bad\u{202E}.md","bad/path"] {
            XCTAssertThrowsError(try chat.saveDeviceSource(DeviceSource(scope:"twin",name:name,kind:"text",text:"no"),scope:"twin"))
        }
    }

    func testProductAndCurrencyNarrowALabelAcrossOlderSources() throws {
        let chat=try PhoneTwinChat(path:":memory:")
        for entry in ["Gói A của Mộc Lan 125.000","Plan A USD 19","Plan A AUD 31","SKU-1234 paid"] + (1...9).map({ "Hải Vân \($0) Gói A 285.000" }) {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:entry,kind:"document",text:entry),scope:"twin")
        }
        func hits(_ query:String) throws -> [String] { try chat.references(for:query,scope:"twin",drafting:true).map(\.text) }
        XCTAssertEqual(try hits("Gói A của Mộc Lan giá bao nhiêu?"),["Gói A của Mộc Lan 125.000"])
        XCTAssertEqual(try hits("How much is Plan A in USD?"),["Plan A USD 19"])
        XCTAssertEqual(try hits("How much is plan a in USD?"),["Plan A USD 19"])
        XCTAssertTrue(try hits("How much is Plan A in CHF?").isEmpty)
        XCTAssertEqual(try hits("SKU 1234"),["SKU-1234 paid"])
        for text in ["Always sign formally","Use a warm greeting"] {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"SKILL.md",kind:"skill",text:text),scope:"twin")
        }
        XCTAssertEqual(try hits("Plan A in USD?"),["Use a warm greeting","Plan A USD 19"])
        XCTAssertEqual(try hits("Draft a reply"),["Use a warm greeting"])
        XCTAssertTrue(try hits("Plan A in CHF?").isEmpty)
        for text in ["Plan A Đông 300"] + (1...9).map({ "Plan A Other \($0)" }) {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:text,kind:"document",text:text),scope:"twin")
        }
        XCTAssertEqual(try hits("Plan A Dong"),["Use a warm greeting","Plan A Đông 300"])
    }

    func testSpecificTermsOutrankGenericHitsAndFoldedTermsReachASCII() throws {
        let chat = try PhoneTwinChat(path:":memory:")
        let source = DeviceSource(scope:"twin",name:"Policy",kind:"document",text:"Refund ETA is 14 days.")
        try chat.saveDeviceSource(source,scope:"twin")
        for index in 1...5 {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Guide",kind:"document",text:"Available colors café "+String(index)),scope:"twin")
        }
        XCTAssertEqual(try chat.references(for:"Available refund ETA?",scope:"twin").first,source)
        let ascii = DeviceSource(scope:"twin",name:"Policy",kind:"document",text:"Doi tra trong 7 ngay.")
        try chat.saveDeviceSource(ascii,scope:"twin")
        XCTAssertEqual(try chat.references(for:"đổi",scope:"twin").first,ascii)
    }

    func testDeviceBundleIsScopedAtomicAndRepeatable() throws {
        let phone = try PhoneTwinChat(path:":memory:")
        let target = try PhoneTwinChat(path:":memory:")
        let skill = DeviceSource(scope:"twin",name:"SKILL.md",kind:"skill",text:"Lotus716")
        let note = DeviceSource(scope:"twin",name:"Note",kind:"text",text:"Ngày mai")
        let ken = DeviceSource(scope:"ken",name:"Brief",kind:"document",text:"Chỉ Ken")
        for source in [skill,note,ken] { try phone.saveDeviceSource(source,scope:source.scope) }
        let data = try phone.deviceBundle(scope:"twin").encoded()
        let bundle = try JSONDecoder().decode(DeviceSourceBundle.self,from:data)
        XCTAssertEqual(bundle.sources,[skill,note])
        XCTAssertThrowsError(try target.mergeDeviceBundle(bundle,scope:"personal"))
        XCTAssertThrowsError(try target.mergeDeviceBundle(DeviceSourceBundle(scope:"twin",sources:[note,ken]),scope:"twin"))
        XCTAssertEqual(try target.deviceUsage(),0)
        try target.saveDeviceSource(skill,scope:"twin")
        for _ in 1...2 { try target.mergeDeviceBundle(bundle,scope:"twin") }
        XCTAssertEqual(try target.deviceBundle(scope:"twin").sources,[skill,note])
        try target.saveProfile(name:"Hold",paused:true)
        XCTAssertThrowsError(try target.mergeDeviceBundle(bundle,scope:"twin"))
    }

    func testDesktopRequestsExcludePrivateMemory() {
        for prompt in ["Mở Excel", "Nhờ mở Excel", "Mở ứng dụng quản lý kho", "Please launch the app Acme Books", "Mở Microsoft Word", "Open /Users/me/Documents/report.pdf", "Mở tệp doanh-thu.xlsx", "Nhờ bạn mở MISA", "Hãy đối chiếu sổ sách trong MISA", "Nhập hóa đơn vào MISA", "Please open the file on my computer", "Update the totals in Excel", "Please take a screenshot of my desktop", "Find the invoice in my Downloads folder", "Install the software on my cloud PC", "Could you launch Google Chrome?", "Run npm test in my terminal", "Move the report from my laptop to my desktop", "Would you please open Word", "Would you run a word count on my computer",
            "/search flowers", "Tìm kiếm trên mạng hoa lan", "Please search the web for orchids"] {
            XCTAssertFalse(DeviceSource.allowsChatMemory(prompt), prompt)
        }
        for prompt in ["Hướng dẫn tôi mở MISA", "Nhờ bạn hướng dẫn tôi mở Excel", "Viết công thức Excel tính thuế", "Mở rộng bài viết về ứng dụng quản lý kho", "Explain how to open Microsoft Word", "Explain how QuickBooks works", "Run a word count on the following paragraph", "Run word count on this text", "How do I install Excel on my cloud PC?", "Please explain how to take a screenshot of my desktop", "Write a script to rename files on my laptop", "Compare cloud PCs with laptops", "Dịch tài liệu này sang tiếng Anh", "Lập kế hoạch chiến dịch"] {
            XCTAssertTrue(DeviceSource.allowsChatMemory(prompt), prompt)
        }
    }

    func testDraftIncludesGuidanceAndSpecificHitsBeforeCommonMatches() throws {
        let chat=try PhoneTwinChat(path:":memory:")
        for index in 1...6 {
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"calendar",kind:"document",text:"Lịch văn phòng "+String(index)),scope:"twin")
        }
        let skill=DeviceSource(scope:"twin",name:"SKILL.md",kind:"skill",text:"End with an apricot.")
        try chat.saveDeviceSource(skill,scope:"twin")
        try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"rail",kind:"document",text:"Lịch họp Monorail là ngày mai"),scope:"twin")
        let result=try chat.references(for:"Lịch họp Monorail",scope:"twin",drafting:true)
        XCTAssertEqual(result.first,skill)
        XCTAssertEqual(result.dropFirst().first?.name,"rail")
        XCTAssertEqual(try chat.references(for:"Lịch họp Monorail",scope:"twin").first?.name,"rail")
    }

    func testUnspacedAndAccentInsensitiveDeviceReferences() throws {
        let chat=try PhoneTwinChat(path:":memory:")
        let src=DeviceSource(scope:"twin",name:"schedule",kind:"document",text:"Hợp đồng\u{c}團隊的開會時間已確定 資料は来週公開されます")
        try chat.saveDeviceSource(src,scope:"twin")
        for word in ["hop","dong","開會","資料"] {
            XCTAssertEqual(try chat.references(for:word,scope:"twin"),[src],word)
            XCTAssertTrue(try chat.references(for:word,scope:"ken").isEmpty)
        }
        let item=try XCTUnwrap(chat.deviceSources("twin").first)
        XCTAssertEqual(try chat.deviceSource(item),src)
        try chat.forgetDeviceSource(item)
        try chat.saveDeviceSource(src,scope:"twin")
        XCTAssertEqual(try chat.references(for:"開會",scope:"twin"),[src])
    }

    func testScopedReferencesAndTransfer() throws {
        let chat=try PhoneTwinChat(path:":memory:")
        let body=String(repeating:"Áo xanh ",count:500)+"Horizon sales 43"
        let source=DeviceSource(scope:"twin",name:"FAQ.md",kind:"document",text:body)
        try chat.saveDeviceSource(source,scope:"twin")
        XCTAssertThrowsError(try chat.saveDeviceSource(source,scope:"twin"))
        XCTAssertThrowsError(try chat.saveDeviceSource(source,scope:"personal"))
        XCTAssertThrowsError(try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"secret",kind:"text",text:"OTP 413523"),scope:"twin"))
        XCTAssertEqual(try chat.deviceUsage(),body.utf8.count)
        XCTAssertTrue(try chat.references(for:"Horizon",scope:"twin").first?.text.contains("43")==true)
        XCTAssertTrue(try chat.references(for:"Horizon",scope:"ken").isEmpty)
        let item=try XCTUnwrap(chat.deviceSources("twin").first)
        XCTAssertEqual(try JSONDecoder().decode(DeviceSource.self,from:JSONEncoder().encode(chat.deviceSource(item))),source)
        try chat.saveDeviceSource(DeviceSource(scope:"ken",name:"FAQ.md",kind:"document",text:body),scope:"ken")
        XCTAssertTrue(try chat.references(for:"unrelated",scope:"ken").isEmpty)
        XCTAssertFalse(try chat.references(for:"Horizon",scope:"ken").isEmpty)
        try chat.saveDeviceSource(DeviceSource(scope:"ken",name:"SKILL.md",kind:"skill",text:"Short paragraphs"),scope:"ken")
        try chat.saveDeviceSource(DeviceSource(scope:"personal",name:"Note",kind:"text",text:"Plain text"),scope:"personal")
        XCTAssertEqual(try chat.references(for:"hello",scope:"ken").count,2)
        XCTAssertEqual(try chat.references(for:"hello",scope:"personal").count,1)
        try chat.deleteTwin()
        XCTAssertTrue(try chat.references(for:"Horizon",scope:"twin").isEmpty)
        XCTAssertEqual(try chat.references(for:"hello",scope:"ken").count,2)
    }

    func testSensitiveContentIsRejectedBeforeSavingAndClearsPartialDraft() throws {
        let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        defer { try? FileManager.default.removeItem(atPath: path) }
        let chat = try PhoneTwinChat(path: path)
        let samples = [#"{"password":"abc","other":"keep"}"#, "ＡＰＩ＿ＫＥＹ： abcdef", "Mật khẩu là private", "Bear" + "er fixture-12345678",
            "Basic ZGVtbzpwYXNz", "Authorization: Basic YTpi", "OTP ４２１３６９", "4111 1111 1111 1111", "sk-" + "fixture123456", "１２３４５６", "to\u{200B}ken=test"]
        for sample in samples {
            try chat.saveDraft("superseded-local-twin-draft", parent: nil)
            XCTAssertThrowsError(try chat.saveDraft(sample, parent: nil))
            XCTAssertTrue(try chat.draft().body.isEmpty)
            XCTAssertThrowsError(try chat.send(sample))
        }
        XCTAssertTrue(try chat.page().entries.isEmpty)
        let disk = try Data(contentsOf: URL(fileURLWithPath: path))
        XCTAssertNil(disk.range(of: Data("superseded-local-twin-draft".utf8)))
        XCTAssertFalse(FileManager.default.fileExists(atPath: path + "-wal"))
        XCTAssertFalse(FileManager.default.fileExists(atPath: path + "-journal"))
        let q = try chat.send("What is the password?")
        XCTAssertThrowsError(try chat.send("example", replyingTo: q))
        XCTAssertThrowsError(try chat.saveDraft("example", parent: q))
        _ = try chat.send("How do I change a password safely?")
        let reference = "Reference 41111111-1111-4111-8111-111111111111"
        XCTAssertThrowsError(try chat.send(reference + " card 4111 1111 1111 1111"))
        for policy in [reference, "What are the basic rules?", "We teach basic mathematics.", "Your password is case-sensitive.", "The API key is generated in Settings."] {
            try chat.saveDraft(policy, parent: nil)
            _ = try chat.send(policy)
            XCTAssertThrowsError(try chat.send(policy + "\nToken=fixture"))
        }
        _ = try chat.send("4432 1098 7654 3210")
    }

    func testImportRejectsSensitiveDraftPairsSourceNamesAndEdits() throws {
        let chat = try PhoneTwinChat(path: ":memory:")
        var draft = PhoneTwinImportDraft()
        for question in ["What is the passcode?", "Mã đăng nhập là gì?", "Password", "What is the recovery phrase?", "What is the private key?", "What is the client secret?", "What is the security code?", "What is the recovery code?"] {
            draft.transcript = question + "\nA: synthetic"
            XCTAssertThrowsError(try chat.saveImportDraft(draft))
            XCTAssertTrue(try chat.importDraft().transcript.isEmpty)
            XCTAssertThrowsError(try chat.importLessons(name: "safe.md", pairs: [(question, "synthetic")]))
        }
        draft.transcript = "safe fragment"
        try chat.saveImportDraft(draft)
        draft.transcript += "\nOTP: 123456"
        XCTAssertThrowsError(try chat.saveImportDraft(draft))
        XCTAssertTrue(try chat.importDraft().transcript.isEmpty)
        XCTAssertThrowsError(try chat.importLessons(name: "safe.md", pairs: [("Office?", "North"),("What is the password?", "example")]))
        XCTAssertThrowsError(try chat.importLessons(name: "token=value.txt", pairs: [("Office?", "North")]))
        XCTAssertTrue(try chat.importedSources().isEmpty)
        let id = try chat.send("Q: Office?\nA: North")
        try chat.approve(id, enabled: true)
        XCTAssertThrowsError(try chat.editAnswer(id, answer: "4111-1111-1111-1111"))
        XCTAssertThrowsError(try chat.saveProfile(name: "OTP: 123456", paused: false))
        XCTAssertFalse(String(decoding: try chat.exportLessons(), as: UTF8.self).contains("4111"))
    }

    func testPrivateProfileEditingExportPauseAndDeleteAfterReopening() throws {
        let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        defer { try? FileManager.default.removeItem(atPath: path) }
        var chat = try PhoneTwinChat(path: path)
        let id = try chat.send("Q: Who?\nA: Ana")
        try chat.saveProfile(name: "Home", paused: false)
        try chat.approve(id, enabled: true)
        _ = try chat.send("Who?")
        try chat.editAnswer(id, answer: "Binh")
        XCTAssertNil(try chat.page().entries.last?.recalled)
        try chat.approve(id, enabled: true)
        try chat.importLessons(name: "note.txt", pairs: [("When?", "Tomorrow")])
        _ = try chat.send("Q: Hidden?\nA: Private")
        let dump = try XCTUnwrap(JSONSerialization.jsonObject(with: chat.exportLessons()) as? [String:Any])
        XCTAssertEqual(dump["name"] as? String, "Home")
        XCTAssertEqual((dump["lessons"] as? [[String:String]])?.compactMap { $0["answer"] }.sorted(), ["Binh","Tomorrow"])
        try chat.saveProfile(name: "Home", paused: true)
        chat = try PhoneTwinChat(path: path)
        XCTAssertTrue(try chat.profile().paused)
        XCTAssertNil(try chat.page().entries.first { $0.text == "Who?" }?.recalled)
        XCTAssertThrowsError(try chat.exportLessons())
        XCTAssertThrowsError(try chat.send("Who?"))
        XCTAssertThrowsError(try chat.approve(id, enabled: true))
        XCTAssertThrowsError(try chat.importLessons(name: "later", pairs: [("Q","A")]))
        try chat.saveDraft("draft", parent: nil)
        try chat.deleteTwin()
        chat = try PhoneTwinChat(path: path)
        XCTAssertTrue(try chat.page().entries.isEmpty)
        XCTAssertTrue(try chat.importedSources().isEmpty)
        XCTAssertTrue(try chat.profile().name.isEmpty)
        XCTAssertTrue(try chat.draft().body.isEmpty)
    }

    func testImportDraftSurvivesRestartAndConflictingSourcesWithdrawIndependently() throws {
        let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        defer { try? FileManager.default.removeItem(atPath: path) }
        var chat = try PhoneTwinChat(path: path)
        var draft = PhoneTwinImportDraft()
        draft.transcript = "Where?\nNorth"; draft.name = "file.md"
        draft.question = "Where?"; draft.answer = "North"; draft.selected = [["Where?","North"]]
        try chat.saveImportDraft(draft)
        chat = try PhoneTwinChat(path: path)
        XCTAssertEqual(try chat.importDraft().selected, draft.selected)
        XCTAssertTrue(try chat.importedSources().isEmpty)
        XCTAssertThrowsError(try chat.importLessons(name: "invalid", pairs: [("Where?","North"),("Where?","South")]))
        XCTAssertEqual(try chat.importDraft().transcript, draft.transcript)
        try chat.importLessons(name: "north.md", pairs: [("Where?","North")])
        XCTAssertTrue(try chat.importDraft().transcript.isEmpty)
        try chat.importLessons(name: "south.md", pairs: [("Where?","South")])
        _ = try chat.send("Where?")
        XCTAssertNil(try chat.page().entries.last?.recalled)
        let sources = try chat.importedSources()
        try chat.withdrawImport(try XCTUnwrap(sources.first { $0.name == "north.md" }).id)
        XCTAssertEqual(try chat.page().entries.last?.recalled, "South")
        try chat.withdrawImport(try XCTUnwrap(sources.first { $0.name == "south.md" }).id)
        XCTAssertNil(try chat.page().entries.last?.recalled)
        try chat.saveImportDraft(draft)
        try chat.saveImportDraft(PhoneTwinImportDraft())
        XCTAssertTrue(try chat.importDraft().transcript.isEmpty)
    }

    func testImportedSourcesRemainSeparateFromChatAndWithdrawAtomically() throws {
        let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        defer { try? FileManager.default.removeItem(atPath: path) }
        var chat = try PhoneTwinChat(path: path)
        _ = try chat.send("Where?")
        try chat.saveDraft("unfinished", parent: nil)
        XCTAssertThrowsError(try chat.importLessons(name: "notes.md", pairs: [("Where?","wrong"), ("Where?","partial")]))
        XCTAssertTrue(try chat.importedSources().isEmpty)
        try chat.importLessons(name: "notes.md", pairs: [("Where?","Hà Nội"), ("When?","Tomorrow")])
        XCTAssertEqual(try chat.draft().body, "unfinished")
        chat = try PhoneTwinChat(path: path)
        XCTAssertNil(try chat.page().entries.last?.recalled)
        _ = try chat.send("Where?")
        XCTAssertEqual(try chat.page().entries.last?.recalled, "Hà Nội")
        let source = try XCTUnwrap(chat.importedSources().first)
        XCTAssertEqual(source.name, "notes.md")
        XCTAssertEqual(try chat.importedExcerpts(source.id).map { $0.1 }, ["Hà Nội", "Tomorrow"])
        try chat.withdrawImport(source.id)
        XCTAssertNil(try chat.page().entries.last?.recalled)
        XCTAssertTrue(try chat.importedSources().isEmpty)
    }

    func testReplyTracksApprovalAmbiguityAndSourceAcrossRestart() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("chat.sqlite").path
        var chat = try PhoneTwinChat(path: path)
        let source = try chat.send("Hỏi: Ở đâu?\nĐáp: Hà Nội")
        let query = try chat.send("Ở đâu?")
        func reply() throws -> String? { try chat.page().entries.first { $0.id == query }?.recalled }
        XCTAssertNil(try reply())
        try chat.approve(source, enabled: true)
        chat = try PhoneTwinChat(path: path)
        XCTAssertEqual(try reply(), "Hà Nội")
        let conflict = try chat.send("Q: Ở đâu?\nA: Khác")
        XCTAssertNil(try reply())
        try chat.remove(conflict)
        try chat.approve(source, enabled: false)
        XCTAssertNil(try reply())
        try chat.approve(source, enabled: true)
        try chat.remove(source)
        XCTAssertNil(try reply())
    }

    func testReplyUsesOnlySelectedQuestionAndWithdrawsWithSource() throws {
        let chat = try PhoneTwinChat(path: ":memory:")
        XCTAssertThrowsError(try chat.send("Here", replyingTo: 999))
        let text = "Dòng một\nDòng hai？"
        let question = try chat.send(text)
        let answer = try chat.send("Ở đây", replyingTo: question)
        XCTAssertThrowsError(try chat.send("Not another question", replyingTo: answer))
        _ = try chat.send(text)
        try chat.approve(answer, enabled: true)
        XCTAssertEqual(try chat.page().entries.last?.recalled, "Ở đây")
        try chat.remove(question)
        let page = try chat.page()
        XCTAssertEqual(page.entries.count, 2)
        XCTAssertFalse(page.entries[0].candidate)
        XCTAssertNil(page.entries.last?.recalled)
    }

    func testDraftSurvivesUnlockAndCannotAttachToDeletedQuestion() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        let first = try PhoneTwinChat(path: file.path)
        let id = try first.send("Where?")
        try first.saveDraft("Still typing", parent: id)
        let chat = try PhoneTwinChat(path: file.path)
        XCTAssertEqual(try chat.draft().prompt, "Where?")
        try chat.remove(id)
        let saved = try chat.draft()
        XCTAssertEqual(saved.body, "Still typing")
        XCTAssertNil(saved.prompt)
        XCTAssertThrowsError(try chat.send(saved.body, replyingTo: saved.parent))
        XCTAssertEqual(try chat.draft().body, saved.body)
        try chat.send(saved.body)
        XCTAssertEqual(try chat.draft().body, "")
    }

    func testPagesKeepOldEvidenceAndBoundReads() throws {
        let chat = try PhoneTwinChat(path: ":memory:")
        XCTAssertThrowsError(try chat.send(String(repeating: "a", count: 2001)))
        let source = try chat.send("Q: Project?\nA: One")
        try chat.approve(source, enabled: true)
        for index in 0..<1200 { try chat.send("Message \(index)") }
        try chat.send("Project?")
        var page = try chat.page()
        XCTAssertEqual(page.entries.last?.recalled, "One")
        var ids = Set<Int64>()
        while true {
            XCTAssertLessThanOrEqual(page.entries.count, PhoneTwinChat.pageSize)
            for entry in page.entries { XCTAssertTrue(ids.insert(entry.id).inserted) }
            guard page.hasOlder else { break }
            page = try chat.page(before: page.entries.first!.id)
        }
        XCTAssertEqual(ids.count, 1202)
    }

    @MainActor
    func testMigratesChatAndImportKeysFromOriginalQuestionsOnlyOnce() async throws {
        let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        defer { try? FileManager.default.removeItem(atPath: path) }
        let question = "ما السعر؟ ؟", other = "ما التكلفة؟؟"
        do {
            let chat = try PhoneTwinChat(path: path)
            try chat.approve(chat.send("Q: \(question)\nA: 19 USD"), enabled: true)
            try chat.importLessons(name: "prior", pairs: [(other, "29 USD")])
            try chat.saveDeviceSource(DeviceSource(scope: "twin", name: "old", kind: "skill", text: "Old price"), scope: "twin")
            try chat.saveDeviceSource(DeviceSource(scope:"twin",name:"Thai",kind:"document",text:"ขนมปลา 50"),scope:"twin")
            for sql in ["UPDATE device_terms SET terms='ขนมปลา'", "UPDATE chat SET lesson_key='ما السعر'", "UPDATE import_lessons SET lesson_key=question", "PRAGMA user_version=0"] {
                try chat.statement(sql) { _ = try chat.step($0) }
            }
        }
        let cancelled = Task {
            _ = try await PhoneTwinChatOpener.shared.open(path: path)
        }
        cancelled.cancel()
        do { try await cancelled.value; XCTFail("Cancelled open returned a store") }
        catch is CancellationError { }
        for attempt in 1...2 {
            let chat = try await PhoneTwinChatOpener.shared.open(path: path)
            XCTAssertEqual(try chat.approvedAnswer(question), "19 USD")
            XCTAssertEqual(try chat.approvedAnswer("ما التكلفة"), "29 USD")
            XCTAssertEqual(try chat.references(for:"ราคาขนมปลาเท่าไร?",scope:"twin").first?.text,"ขนมปลา 50")
            XCTAssertTrue(try chat.statement("SELECT 1 FROM pragma_user_version WHERE user_version=2") { try chat.step($0) })
            XCTAssertTrue(try chat.references(for: question, scope: "twin", drafting: true).isEmpty)
            XCTAssertTrue(try chat.references(for: other, scope: "twin", drafting: true).isEmpty)
            if attempt == 1 {
                for table in ["chat", "import_lessons"] {
                    try chat.statement("CREATE TRIGGER watch_\(table) BEFORE UPDATE OF lesson_key ON \(table) BEGIN SELECT RAISE(ABORT,'repeated reindex'); END") { _ = try chat.step($0) }
                }
            }
        }
    }
}
