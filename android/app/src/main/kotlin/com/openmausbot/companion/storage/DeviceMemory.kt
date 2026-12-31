package com.openmausbot.companion.storage

import android.database.sqlite.SQLiteDatabase
import android.os.CancellationSignal
import android.util.Base64
import com.openmausbot.companion.core.DeviceSource
import java.security.MessageDigest
import org.json.JSONArray
import org.json.JSONObject

internal class DeviceMemory(private val db: SQLiteDatabase, migration: CancellationSignal? = null) {
    companion object {
        private val fillerTerms = "the an it my our your its me we this that these those is are of for in to at on do does how can could would what when where which who why with and please la cua cho toi xin hoi thi nhu nao co khong".split(" ").toSet()
        private val priceTerms = setOf("price","pricing","cost","costs","plan","package","much","gia","goi","bao","nhieu")
        private val draftRequest = Regex("""^(?:nhắn|dặn)\s""")
        private val draftPhrases = Regex("""^(?:nhắn|dặn)\s+(?:(?:cho\s+)?(?:khách(?:\s+hàng)?|(?:đội|nhóm)(?:\s+kinh\s+doanh)?)\s+(?=giá\s+bán\b)|(?:đội|nhóm|cho)\s+)|(?<![\p{L}\p{N}])(?:bản(?=\s+địa\s+hóa)|cách(?=\s+(?:dịch|hỗ trợ|chuyển))|và|để|nhé)(?![\p{L}\p{N}])""")
        private val listSeparator = Regex("""\s(?:và|hay|hoặc)\s+|(?<!\p{N})[,;/&+]|[,;/&+](?!\p{N})""")
        private val priceRequest = Regex("""(?<!\p{L})(?:giá|bao\s+nhiêu|prices?|pricing|costs?)(?!\p{L})""")
        private val purchasePrice = Regex("""(?<!\p{L})giá\s+mua(?!\p{L})""", RegexOption.IGNORE_CASE)
        private val sellingPrice = Regex("""(?<!\p{L})giá\s+bán(?!\p{L})""")
        private val purchaseRequest = Regex("""(?<!\p{L})giá\s+(?:bán\s*(?:(?:và|hay|hoặc|so với)\s+|[/,]\s*))?mua(?!\p{L})""")
        private val planEnd = Regex("""(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)$""",RegexOption.IGNORE_CASE)
        private val planStart = Regex("""^(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)\b""",RegexOption.IGNORE_CASE)
        private val noteTime = Regex("""\p{N}{1,2}[:.]\p{N}{2}[:.]\p{N}{2}(?!.*\.\p{L}[\p{L}\p{N}]*$)""")
        private val mixedPriceTitle = Regex("""(?<!\p{L})giá\s+(?:mua\s*(?:và|hay|hoặc|so với|[&/,，;；|–—-])\s*(?:giá\s+)?bán|bán\s*(?:và|hay|hoặc|so với|[&/,，;；|–—-])\s*(?:giá\s+)?mua)(?!\p{L})""")
        private const val ENGLISH_SALE = """(?:sale|selling|retail)[ \t]+prices?\b"""
        private val saleTitle = Regex("""^(?:#{1,6}\s*)?(?:(?:bảng\s+)?giá\s+bán(?!\p{L})|bán\s*[:：]|$ENGLISH_SALE)""")
        private val planSaleTitle = Regex("""^(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)\s*[:：-]?\s+(?:giá\s+)?bán(?!\p{L})""")
        private val saleColumn = Regex("""^\|?\s*["“]?(?:(?:tên\s+)?(?:gói|sản phẩm)|plan|tier|model|series|sku)["”]?\s*[,，;；|\t](?:.*[,，;；|\t])?\s*["“]?\s*giá\s+bán(?!\p{L})""")
        private val planSale = Regex("""(?<!\p{L})(?:giá|(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+))\s+bán(?!\p{L})|[:：]\s*$ENGLISH_SALE""")
        private val saleVerb = Regex("""(?<![\p{L}\p{N}])bán(?![\p{L}\p{N}])""")
        private val priceRecipient = Regex("""(?:^|\s+)cho\s+khách(?![\p{L}\p{N}]).*$""")
        private val recipientIntro = Regex("""^\s*cho\s+khách(?:\s+hàng)?(?:\s+[\p{L}\p{N}_.-]+)?(?:\s+biết)?\s*""")
        private val prerequisite = Regex("""(?<!\p{L})(?:kèm(?:\s+(?:với|theo))?|(?:(?:chỉ|áp\s+dụng)\s+(?:khi|nếu)|phải|cần|yêu\s+cầu|bắt\s+buộc)(?:\s+(?:đã|đang))?(?:\s+(?:mua|có|dùng|sử\s+dụng|đăng\s+ký|kích\s+hoạt))?|requires?|(?:only|bundled|purchased|combined|paired)\s+with)\s+(?=(?:gói|goi|plan|tier|model|series|sku)(?!\p{L}))""",RegexOption.IGNORE_CASE)
        private val emphasis = Regex("""(?<![\p{L}\p{N}])[*_]+|[*_]+(?![\p{L}\p{N}])""")
        private val listWrap = Regex("""([,，]|[;；](?=[ \t]*(?:\r\n?|\n)[ \t]*[*_]*(?:gói|goi|plan|tier|model|series|sku)\b))[ \t]*(?:\r\n?|\n)[ \t]*""",RegexOption.IGNORE_CASE)
        private val listMarker = Regex("""^(?:(?:[-+>•]|\d{1,6}[.)])[ \t]+)+""")
        private val markdownHeading = Regex("""^#{1,6}(?=\s)""")
        private val sectionHeading = Regex("""^#{1,6}\s|[:：]$""")
        private val exampleHeading = Regex("""^(?:#{1,6}\s+)?(?:ví\s+dụ|examples?)\s*[:：]$""")
        private const val OWNER_LABEL = """(?:(?:#{1,6}|[-+>•]|\d{1,6}[.)])[ \t]+)?(?:chủ|người bán|owner|seller|policy|chính sách)\s*[:：]"""
        private val policyAmount = Regex("""(?<!\p{L})(?:phụ (?:phí|thu)|giảm giá|chiết khấu|phí|thuế|surcharges?|discounts?|fees?|tax)(?!\p{L})""")
        private val conditionalPlan = Regex("""^(?:nếu|khi)\s+""")
        private val offerPrefix = Regex("""^(?:nếu|khi|chỉ|cho|dành cho|áp dụng|riêng|với|mua kèm|trả trước|thanh toán|for|only|if|when|with)(?!\p{L})""")
        private val ownerLabel = Regex("""^$OWNER_LABEL""", RegexOption.IGNORE_CASE)
        private val ownerSection = Regex("""^(?:#{1,6}\s|$OWNER_LABEL)""", RegexOption.IGNORE_CASE)
        private val ownerAfterQuote = Regex("""[\s;；,，.!?。！？:：—–-]*(?=$OWNER_LABEL)""", RegexOption.IGNORE_CASE)
        private val pricedPlan = Regex("""^(?:giá\s+mua\s*[:：]?\s*)?((?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|[0-9]+))\s*[:：=-]?\s*(?:giá\s+mua\s*[:：=]?\s*)?(?:là\s+)?(?:(?:[a-z]{3}|\p{Sc})\s*)?\d[\d.,]*(?:\s*(?:[a-z]{3}|\p{Sc}|đ))?[.;；,，]?$""", RegexOption.IGNORE_CASE)
        private val plainPlan = Regex("""^(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)$""")
        private val allPlans = Regex("""(?<!\p{L})(?:(?:tất\s+cả(?:\s+các)?|mọi)\s+gói|all\s+(?:plans|tiers|packages))(?![\p{L}\p{N}])""")
        private val sharedSubject = Regex("""(?:^\s*(?:both|cả\s+(?:hai|2))|(?<!\p{L})(?:cả\s+(?:hai|2)\s+gói|both\s+(?:plans|tiers|packages)))(?![\p{L}\p{N}])""")
        private val paragraphBreak = Regex("""\r\n|[\r\n\f\u2028\u2029]""")
        private val priceHeading = Regex("""^(?:#{1,6}\s*)?(?:bảng\s+)?giá\s+(?:mua|bán)(?:\s*(?:[(（]\s*[a-z]{3}\s*[)）]|[a-z]{3}))?\s*(?:[:：]|$)""", RegexOption.IGNORE_CASE)
        private val annotation = Regex("""\s*(?:\([^()（）]*\)|（[^()（）]*）)""")
        private val costValue = Regex("""giá\s+mua\s*[:=]?\s*(?:(?:[a-z]{3}|\p{Sc})\s*)?[0-9]+(?:[.,][0-9]+)*(?:\s*(?:[a-z]{3}|\p{Sc}|đ))?""")
        private val sentenceBoundary = Regex("""[;!?。！？；\r\n]|\.(?=\s)""")
        private val offerSeparator = Regex("""[;!?。！？；\r\n]|\.(?!(?<=\bpr\.)\s+(?:måned|år)(?![\p{L}\p{N}]))(?=\s)|[,，](?![0-9])|\s+(?:vs\.?|versus|and|or|và|so với|hoặc)\s+""", RegexOption.IGNORE_CASE)
        private val customerClaim = Regex("""(?:^|[“"«\f\u2028\u2029]|${offerSeparator.pattern})\s*(?:(?:#{1,6}|[-+>•]|\d{1,6}[.)])[ \t]+)?(?:(?:(?:the|a) )?(?:customer|buyer|client)\s+(?:(?:claims?|says?|wrote)\b|(?:requests?|e-?mail|message)(?=\s*:))|khách(?: hàng)?\s+(?:nói|yêu cầu|cho rằng))""", RegexOption.IGNORE_CASE)
        private val policyStatement = Regex("""(?:\b(?:polic(?:y|ies)|requires? (?:manager )?approval|approval (?:is )?required|only (?:after|if|when|with))\b|chính sách|cần phê duyệt|chỉ (?:sau|khi))""")
        private val banSpellings = Regex("""(?<![\p{L}\p{N}])b[aáàảãạăắằẳẵặâấầẩẫậ]n(?![\p{L}\p{N}])""")
        private val labels = Regex("""(?<![\p{L}\p{N}])(goi|plan|tier|model|series|sku)[\s./:_‐‑–-]+([a-z]|\d+)(?![\p{L}\p{N}])""")
        private val monthlyRate = Regex("""(?:ក្នុងមួយខែ|တစ်လလျှင်|ต่อเดือน|ຕໍ່ເດືອນ|รายเดือน|月額|每月|月付|按月|毎月|(?:/\s*(?:mo|month|tháng)|(?<![\p{L}\p{M}\p{N}])(?:monthly|(?:per|a|each|every)\s+month(?!\s+ago\b)|(?:mỗi|hàng|hằng|theo)\s+tháng|(?:một|1)\s+tháng(?!\s+(?:[0-9]|trước|sau|qua|nữa|nay))|mensuellement|दर\s+महिन्याला|miesięcznie|bawat\s+buwan|மாதத்திற்கு|ਪ੍ਰਤੀ\s+ਮਹੀਨਾ|प्रति\s+महिना|kuukaudessa|kowane\s+wata|په\s+میاشت\s+کې|mensalmente|mensilmente|maandelijks|প্রতি\s+মাসে|ежемесячно|månatligen|per\s+month|pro\s+monat|प्रति\s+माह|на\s+місяць|per\s+bulan|per\s+maand|per\s+månad|pr\.?\s+måned|per\s+måned|kwa\s+mwezi|ngenyanga|പ്രതിമാസം|monatlich|mensuelle|par\s+mois|દર\s+મહિને|τον\s+μήνα|на\s+месец|mjesečno|na\s+mesec|kwa\s+ọnwa|ku\s+kwezi|ತಿಂಗಳಿಗೆ|щомісяця|por\s+mês|в\s+месяц|al\s+mese|sebulan|pe\s+lună|(?<=ron\s)lunar|(?<=lei\s)lunar|lunar(?=\s+[0-9.,]+\s+(?:de\s+)?(?:ron|lei))|měsíčně|havonta|месечно|mesačne|ji['’]atti|ամսական|mensual|mensuel|mensile|bulanan|ماهیانه|al\s+mes|در\s+ماه|شهريًا|ماہانہ|bishii|mensal|ماهانه|aylık|לחודש|నెలకు|айына|oyiga|თვეში|मासिक|شهريا|මසකට|lóṣù|ayda|сард|شهري|በወር|매월|월간|월별))(?![\p{L}\p{M}\p{N}]))""")
        private val annualRate = Regex("""(?:ក្នុងមួយឆ្នាំ|တစ်နှစ်လျှင်|ต่อปี|ຕໍ່ປີ|รายปี|年額|年間(?=料金|価格|費用|プラン)|每年|年付|按年|毎年|(?:/\s*(?:yr|year|năm)|(?<![\p{L}\p{M}\p{N}])(?:annual(?:ly)?|yearly|(?:per|a|each|every)\s+(?:year|annum)(?!\s+ago\b)|(?:mỗi|hàng|hằng|theo)\s+năm|(?:một|1)\s+năm(?!\s+(?:[0-9]|trước|sau|qua|nữa|nay))|kowace\s+shekara|సంవత్సరానికి|annuellement|annualmente|प्रति\s+वर्ष|bawat\s+taon|anualmente|per\s+tahun|প্রতি\s+বছর|ஆண்டிற்கு|ਪ੍ਰਤੀ\s+ਸਾਲ|τον\s+χρόνο|на\s+година|kwa\s+mwaka|sannadkii|waggaatti|წელიწადში|പ്രതിവർഷം|په\s+کال\s+کې|jaarlijks|per\s+year|pro\s+jahr|all['’]anno|per\s+jaar|दर\s+वर्षी|દર\s+વર્ષે|vuodessa|godišnje|ngonyaka|ku\s+mwaka|ವರ್ಷಕ್ಕೆ|jährlich|annuelle|ежегодно|por\s+ano|rocznie|setahun|годишње|na\s+leto|kwa\s+afọ|տարեկան|a\s+l['’]any|वार्षिक|щорічно|annuale|tahunan|årligen|al\s+año|par\s+an|на\s+рік|yıllık|در\s+سال|سنويًا|سالانہ|per\s+år|pr\.?\s+år|évente|lọ́dún|жылына|yiliga|annuel|سالانه|в\s+год|pe\s+an|ročně|වසරකට|ročne|anual|سنويا|לשנה|በዓመት|ildə|жилд|سنوي|매년|연간|연별))(?![\p{L}\p{M}\p{N}]))""")
        private val article = Regex("""(?<!\b(?:[Dd]oes|[Ii]s|[Ww]ill|[Hh]as|[Cc]an|[Ww]ould|[Dd]id|[Ss]hould|[Cc]ould|[Aa]bout|[Uu]nder|[Uu]sing|[Oo]n)\s)\b(?:[Pp]lan|[Mm]odel)\s+an?(?!\s+(?:(?:and|or|vs\.?|versus|và|hoặc|so với)\s+(?:[Pp]lan|[Mm]odel|[Tt]ier|[Gg]ói)|includes?|covers?|supports?|allows?|offers?|provides?|costs?|pric(?:e|ing)|fees?|in|for|from|of|on|at|with|per|usd|eur|vnd|(?:monthly|annual(?:ly)?|yearly|renewal(?!\s+(?:for|with)\s+(?:new|existing|the|our|his|her|my|a|an|all|any)\b))(?=\s+(?:costs?|pric(?:e|ing)|fees?|rates?|charges?|(?:and|or|vs\.?|versus|và|hoặc|so với)\s+(?:[Pp]lan|[Mm]odel|[Tt]ier|[Gg]ói)|(?:with(?:out)?|before|after|incl(?:uding)?|plus|in|per|for)\s+(?:(?:[A-Z][a-z]{2,}|[A-Z]{3}|vat|gst|(?<=in )[a-z]{3}|(?<=(?:monthly|yearly|annual|annually|renewal) for )[a-z]{2,})|\d+|tax(?:es)?|fees?|discounts?|seats?|users?))\b|\s*(?:[?.!,]|$)))\b)(?=\s+\p{L})""")
        const val BUNDLE = "startupbot-memory-bundle-v1"
        const val MAX_COUNT = 128
        const val MAX_EXPORT_TEXT = 1024 * 1024
        const val MAX_FILE = 4 * 1024 * 1024
    }
    data class Item(val id: Long, val scope: String, val name: String, val kind: String, val bytes: Int)
    init {
        db.execSQL("CREATE TABLE IF NOT EXISTS device_sources(id INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT,name TEXT,kind TEXT,size INTEGER,hash TEXT,UNIQUE(scope,kind,hash))")
        db.execSQL("CREATE TABLE IF NOT EXISTS device_parts(id INTEGER PRIMARY KEY,source INTEGER,part INTEGER,UNIQUE(source,part))")
        db.execSQL("CREATE VIRTUAL TABLE IF NOT EXISTS device_text USING fts4(body,tokenize=unicode61)")
        db.execSQL("CREATE VIRTUAL TABLE IF NOT EXISTS device_terms USING fts4(terms,tokenize=unicode61)")
        db.execSQL("""CREATE TRIGGER IF NOT EXISTS drop_device_terms BEFORE DELETE ON device_parts BEGIN
          DELETE FROM device_terms WHERE docid=OLD.id;
        END""")
        db.execSQL("""CREATE TRIGGER IF NOT EXISTS drop_device_parts BEFORE DELETE ON device_sources BEGIN
          DELETE FROM device_text WHERE docid IN (SELECT id FROM device_parts WHERE source=OLD.id);
          DELETE FROM device_parts WHERE source=OLD.id;
        END""")
        if (db.version==1) indexDeviceTerms(migration)
    }

    private fun indexDeviceTerms(migration: CancellationSignal?) {
        db.beginTransaction()
        try {
            if (db.version==1) {
                val query="SELECT docid,body FROM device_text WHERE body GLOB '*[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff]*'"
                db.rawQuery(query,null,migration).use { rows ->
                    db.compileStatement("INSERT OR REPLACE INTO device_terms(docid,terms) VALUES(?,?)").use { update ->
                        while (rows.moveToNext()) {
                            migration?.throwIfCanceled()
                            update.bindLong(1,rows.getLong(0))
                            update.bindString(2,lookupTerms(rows.getString(1)).joinToString(" "))
                            update.executeInsert()
                        }
                    }
                }
                migration?.throwIfCanceled()
                db.version=2
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    fun usage(): Long = db.compileStatement("SELECT coalesce(sum(size),0) FROM device_sources").use { it.simpleQueryForLong() }

    fun list(scope: String, limit: Int): List<Item> = db.rawQuery(
        "SELECT id,name,kind,size FROM device_sources WHERE scope=? ORDER BY id DESC LIMIT ?", arrayOf(scope,limit.toString())
    ).use { c -> buildList {
        while (c.moveToNext()) add(Item(c.getLong(0),scope,c.getString(1),c.getString(2),c.getInt(3)))
    } }

    // unicode61 alone misses Vietnamese accents and words without spaces.
    // Additional search terms never replace the original passage or exported text.
    private fun lookupTerms(text: String): List<String> {
        val normalized = java.text.Normalizer.normalize(text,java.text.Normalizer.Form.NFKD)
            .lowercase().replace(Regex("\\p{M}"),"").replace('đ','d')
        val terms = Regex("[\\p{L}\\p{N}]{2,48}").findAll(normalized).map { it.value }.toMutableSet()
        for (run in Regex("[\\u0e00-\\u0eff\\u1000-\\u109f\\u1780-\\u17ff\\u3040-\\u30ff\\u3400-\\u9fff]{2,}").findAll(normalized)) {
            terms.addAll(run.value.windowed(2))
        }
        return terms.toList()
    }

    fun add(scope: String, source: DeviceSource) = write(scope, listOf(source), false)

    fun merge(scope: String, bundle: JSONObject, active: () -> Boolean = { true }) {
        require(bundle.opt("format") == BUNDLE && bundle.opt("scope") == scope)
        val rows = bundle.getJSONArray("sources")
        require(rows.length() in 1..MAX_COUNT)
        val sources = List(rows.length()) { index ->
            val row = rows.getJSONObject(index)
            require(row.opt("format") == DeviceSource.FORMAT && row.opt("scope") == scope)
            DeviceSource(scope, row.get("name") as String, row.get("kind") as String, row.get("text") as String)
        }
        require(sources.sumOf { it.text.toByteArray().size.toLong() } <= MAX_FILE)
        write(scope, sources, true, active)
    }

    private fun write(scope: String, sources: List<DeviceSource>, merging: Boolean, active: () -> Boolean = { true }) {
        db.beginTransaction()
        try {
            if (scope == "twin") db.rawQuery("SELECT paused FROM twin_profile WHERE slot=1",null).use { check(!it.moveToFirst() || it.getInt(0)==0) }
            for (source in sources) {
                check(active())
                insert(scope, source, merging)
            }
            check(active())
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    private fun insert(scope: String, source: DeviceSource, merging: Boolean) {
        val bytes = source.text.toByteArray()
        require(source.scope == scope && scope in listOf("ken","twin","personal"))
        require(source.kind in listOf("skill","text","document") && source.name.isNotBlank() && source.name.length <= 180)
        require(source.name.none { it.isISOControl() || it in '\u202a'..'\u202e' || it in '\u2066'..'\u2069' || it == '/' || it == '\\' })
        require(source.text.isNotBlank() && source.text.none { it.isISOControl() && it !in "\t\n\r\u000c" } && bytes.size <= DeviceSource.MAX_BYTES)
        if (PhoneTwinSensitive.blocks(source.text) || PhoneTwinSensitive.blocks(source.name)) throw PhoneTwinSensitiveContent()
        val hash = Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(bytes),Base64.NO_WRAP)
        if (merging && db.rawQuery("SELECT 1 FROM device_sources WHERE scope=? AND kind=? AND hash=?",
            arrayOf(scope,source.kind,hash)).use { it.moveToFirst() }) return
        require(usage()+bytes.size<=DeviceSource.LOCAL_ALLOWANCE)
        val id = db.compileStatement("INSERT INTO device_sources(scope,name,kind,size,hash) VALUES(?,?,?,?,?)").use {
            it.bindString(1,scope); it.bindString(2,source.name); it.bindString(3,source.kind)
            it.bindLong(4,bytes.size.toLong()); it.bindString(5,hash)
            it.executeInsert().also { row -> check(row>0) }
        }
        val sheet=lastPriceHeading(source.text)!=null || source.text.lineSequence().any(::sheetCurrency)
        var index=0
        var part=0L
        while (index<source.text.length) {
            var end=index
            var size=0
            while (end<source.text.length) {
                val point=source.text.codePointAt(end)
                val next=size+when { point<128 -> 1; point<2048 -> 2; point<65536 -> 3; else -> 4 }
                if (next>1200) break
                end+=Character.charCount(point)
                size=next
                if (size>960 && Character.isWhitespace(point) && (!sheet || point==10 || point==12 || point==13)) break
            }
            val row=db.compileStatement("INSERT INTO device_parts(source,part) VALUES(?,?)").use {
                it.bindLong(1,id); it.bindLong(2,part++); it.executeInsert()
            }
            val body=source.text.substring(index,end)
            db.execSQL("INSERT INTO device_text(docid,body) VALUES(?,?)", arrayOf<Any>(row,body))
            if (body.any { it.code>=128 }) {
                db.execSQL("INSERT INTO device_terms(docid,terms) VALUES(?,?)",arrayOf<Any>(row,lookupTerms(body).joinToString(" ")))
            }
            index=end
        }
    }

    fun forget(item: Item) = db.delete("device_sources","id=? AND scope=?",arrayOf(item.id.toString(),item.scope))

    fun displayTitle(item: Item): String {
        if (item.kind != "text" && !(item.kind == "skill" && noteTime.containsMatchIn(item.name))) return item.name
        val sql = "SELECT substr(t.body,1,512) FROM device_parts p JOIN device_text t ON t.docid=p.id WHERE p.source=? AND p.part=0"
        return db.rawQuery(sql, arrayOf(item.id.toString())).use { cursor ->
            if (!cursor.moveToFirst()) return@use item.name
            val first = cursor.getString(0).trimStart().lineSequence().first().trim().replace(Regex("""\s+""")," ")
            when {
                first.isEmpty() -> item.name
                first.codePointCount(0,first.length) <= 64 -> first
                else -> first.take(first.offsetByCodePoints(0,63)) + "…"
            }
        }
    }

    fun read(item: Item): DeviceSource {
        val body=db.rawQuery("SELECT t.body FROM device_parts p JOIN device_text t ON t.docid=p.id WHERE p.source=? ORDER BY p.part",arrayOf(item.id.toString())).use { c ->
            buildString { while (c.moveToNext()) append(c.getString(0)) }
        }
        check(body.isNotBlank() && body.toByteArray().size == item.bytes)
        return DeviceSource(item.scope,item.name,item.kind,body)
    }

    private fun record(item: Item): JSONObject = JSONObject().put("format",DeviceSource.FORMAT).put("name",item.name)
        .put("scope",item.scope).put("kind",item.kind).put("text",read(item).text)

    fun export(item: Item): ByteArray = record(item).toString().toByteArray()

    fun exportBundle(items: List<Item>): ByteArray {
        require(items.size in 1..MAX_COUNT && items.sumOf { it.bytes } <= MAX_FILE)
        val scope = items.first().scope
        require(items == list(scope,MAX_COUNT+1))
        val rows = JSONArray()
        for (item in items.asReversed()) rows.put(record(item))
        return JSONObject().put("format",BUNDLE).put("scope",scope).put("sources",rows)
            .toString().toByteArray().also { require(it.size <= MAX_FILE) }
    }

    private enum class Period { MONTH, YEAR }
    private data class Rate(val unit:Period, val rest:String)
    private val amount=Regex("""\p{Sc}\s*[0-9]|[0-9]\s*(?:\p{Sc}|đ|円|/(?:mo|yr|month|year))|^\s*[0-9]+(?:[.,][0-9]+)?\s*(?:monthly|yearly|annually)\b|\bfree\b|miễn phí|(?:\b(?:prices?|costs?|fees?|charges?|pay|paid)\b|giá)\s*(?:is|of|:|=)?\s*[0-9]""",RegexOption.IGNORE_CASE)
    private val currencySymbols=mapOf("€" to "eur","₫" to "vnd","£" to "gbp","₹" to "inr","₩" to "krw","฿" to "thb","₽" to "rub","₺" to "try","₪" to "ils","₱" to "php","₦" to "ngn","₴" to "uah","₡" to "crc","₲" to "pyg","₭" to "lak","₮" to "mnt","₸" to "kzt","₾" to "gel","₼" to "azn","₵" to "ghs","৳" to "bdt","៛" to "khr","؋" to "afn")
    private val currencyAmount=Regex("""(?:[0-9]\s*([a-z]{3}\b|(?!\$)\p{Sc})|(\b[a-z]{3}|(?!\$)\p{Sc})(?=\s*[0-9]))""")
    private fun priceEvidence(text:String):Boolean = amount.containsMatchIn(text) || amount.containsMatchIn(period(text)?.rest.orEmpty()) || hasCurrencyAmount(text)
    private fun hasCurrencyAmount(text:String,wanted:Collection<String>?=null,fallback:String?=null)=
        currencyAmount.findAll(text.lowercase()).any {
            val code=it.groupValues[1].ifEmpty { it.groupValues[2] }
            if ((code=="¥" || code=="￥") && (fallback=="jpy" || fallback=="cny")) return@any false
            wanted?.contains(currencySymbols[code] ?: code) ?: (code.length!=3 || runCatching { java.util.Currency.getInstance(code.uppercase()) }.isSuccess)
        }
    private val chargeParts=Regex("""[;!?。！？；\r\n]+|(?:,|\.(?!(?<=\bpr\.)\s+(?:måned|år)(?![\p{L}\p{N}])))(?=\s)|\s+(?:includes?|including|plus|with|and|comes with|bao gồm|kèm|và)\s+""")
    private val billed=Regex("""(?<![\p{L}\p{M}])(?:charged|billed|payable|invoiced|billing|payments?|rates?|fees?|prices?|pricing|costs?|subscriptions?|giá|thanh toán|tính phí|thu phí|factur(?:é(?:e?s?)?|ad[oa]s?|ation|at[ăa]?|are)|faturad[oa]s?|cobrad[oa]s?|abgerechnet|abrechnung|berechnet|fatturat[oaie]|fatturazione|gefactureerd|geïncasseerd|fakturer(?:as|es|ing|t)|laskutetaan|rozliczan[ey]|оплата|оплачивается|взимается|сплачується|účtován[ao]?|faturalandırılır|ditagih|dikenakan bayaran|babayaran)(?![\p{L}\p{M}])|請求|收费|收費|计费|計費|청구|เรียกเก็บเงิน|शुल्क""")
    private val featureSchedule=Regex("""\b(?:monthly|annual|yearly)\s+(?:(?:usage\s+)?(?:reports?|updates?|newsletters?|meetings?|summaries|summary|reviews?|emails?|backups?|webinars?)\b)|(?:báo cáo|cập nhật|bản tin|sao lưu)\s+(?:mỗi|hàng|hằng)\s+(?:tháng|năm)""")
    private fun barePeriod(text:String): Boolean = period(text)?.rest?.none { it.isLetterOrDigit() } == true

    private fun period(text: String, desired:Period?=null, priced:Boolean?=null): Rate? {
        var value=java.text.Normalizer.normalize(text,java.text.Normalizer.Form.NFKC).lowercase().replace('_',' ')
            .replace(Regex("""tháng\s+1\s+năm"""),"tháng năm")
        if (desired!=null) {
            val requireCharge=priced ?: priceEvidence(value)
            if (requireCharge || "every" in value || "each" in value) {
                val segments=value.split(chargeParts).filter { it.isNotBlank() }
                value=segments.mapIndexed { index,raw ->
                    if (requireCharge && index>0 && barePeriod(raw) && priceEvidence(segments[index-1]) && period(segments[index-1])==null) return@mapIndexed raw
                    val part=if (requireCharge) raw.replace(featureSchedule," ") else raw
                    if (billed.containsMatchIn(part) || priceEvidence(part)) part
                    else if (requireCharge) part.replace(monthlyRate," ").replace(annualRate," ")
                    else part.replace(Regex("""\b(?:every|each)\s+(?:month|year|annum)\b""")," ")
                }.joinToString(" ")
            }
        }
        if (desired==null) value=value.replace(featureSchedule," ")
        val monthly=value.replace(monthlyRate," ")
        val annual=value.replace(annualRate," ")
        if (desired!=null && monthly!=value && annual!=value) return Rate(desired,monthly.replace(annualRate," "))
        if (monthly!=value && annual==value) return Rate(Period.MONTH,monthly)
        if (annual!=value && monthly==value) return Rate(Period.YEAR,annual)
        return null
    }

    private val seatStart="""(?<![\p{L}\p{N}.,\p{Sc}])"""
    private val seatUnit="""[\s-]+(?:users?|seats?|người(?:\s+dùng)?)(?![\p{L}\p{N}])"""
    private val minimum="""(?:(?:at least|minimum(?: of)?|tối thiểu)\s+([0-9]{1,7})|([0-9]{1,7})\s*\+)"""
    private val maximum="""(?:up to|at most|maximum(?: of)?|tối đa|đến)\s+([0-9]{1,7})"""
    private val standaloneCap=Regex("""(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)\s*[:：]?\s*(?:supports?\s+)?$maximum$seatUnit[.。]?""")
    private val seatJoin=seatUnit+"""(?:\s*[,;/]\s*|\s+)(?:(?:and|but|và|nhưng)\s+)?(?:(?:requires?|supports?|allows?|yêu cầu|cho phép)\s+)?"""
    private val lowerFirst=Regex("$seatStart$minimum$seatJoin$maximum(?=$seatUnit)")
    private val upperFirst=Regex("$seatStart$maximum$seatJoin$minimum(?=$seatUnit)")
    private val betweenSeats=Regex("""$seatStart(?:between|từ)\s+([0-9]{1,7})\s+(?:and|và)\s+([0-9]{1,7})(?=$seatUnit)""")
    private val seatRange=Regex("""$seatStart(?:([0-9]{1,7})\s*(?:[-‐‑–—]|to|through|đến)\s*([0-9]{1,7})|$minimum|$maximum)$seatUnit""")

    private fun normalizeSeats(text:String)=java.text.Normalizer.normalize(text,java.text.Normalizer.Form.NFC).lowercase()
        .replace(betweenSeats,"$1-$2").replace(lowerFirst,"$1$2-$3").replace(upperFirst,"$2$3-$1")

    private fun seatLimits(part:String): IntRange? {
        var low=0
        var high=Int.MAX_VALUE
        var found=false
        for (hit in seatRange.findAll(part)) {
            val groups=hit.groups
            found=true
            low=maxOf(low,(groups[1] ?: groups[3] ?: groups[4])?.value?.toInt() ?: 0)
            high=minOf(high,(groups[2] ?: groups[5])?.value?.toInt() ?: Int.MAX_VALUE)
        }
        return if (found) low..high else null
    }

    private val seats=Regex("""(?:^|[^\p{L}\p{N}.,+–—-])([0-9]{1,7})[\s-]+(?:users?|seats?|người(?:\s+dùng)?)(?![\p{L}\p{N}])""")
    private fun seatCounts(text:String): Set<String> {
        val value=normalizeSeats(text).replace(seatRange," ")
        return seats.findAll(value).map { it.groupValues[1] }.toSet()
    }

    private fun thaiSubjects(text:String): Set<String> {
        if (text.none { it in 'ก'..'ฮ' }) return emptySet()
        val iterator=java.text.BreakIterator.getWordInstance(java.util.Locale.forLanguageTag("th"))
        iterator.setText(text)
        val words=mutableSetOf<String>()
        var start=iterator.first()
        while (true) {
            val end=iterator.next()
            if (end==java.text.BreakIterator.DONE) break
            val part=text.substring(start,end)
            val word=if (part.any { it in 'ก'..'ฮ' } && text.startsWith("ของ",start-"ของ".length)) "ของ"+part else part
            if (word.any { it in 'ก'..'ฮ' } && word !in listOf("ราคา","เท่าไร","เท่าไหร่","ของ")) words+=word
            start=end
        }
        return words
    }

    private fun offerClauses(text:String, source:Boolean=false): List<String> {
        val parts=normalizeSeats(text).replace(Regex("""((?:^|\s)(?:for|cho|của)\s+[\p{L}][\p{L}\p{M}\p{N}'’&-]*(?:\s+[\p{L}][\p{L}\p{M}\p{N}'’&-]*){0,6}?)\s+(?:and|và)\s+(?!(?:plan|model|tier|series|sku|gói|goi|for|cho|của|up|at|requires?|supports?|includes?|monthly|yearly|annual|annually|per|from|in|giá)(?![\p{L}]))(?=\p{L})"""),"$1 & ")
            .replace(Regex("""(?<=\b(?:19|20)[0-9]{2})(?:\s*,\s*(?:(?:and|or|và|hoặc)\s+)?|\s+(?:and|or|và|hoặc)\s+)(?=(?:19|20)[0-9]{2}\b(?:[ \t]*(?:$|[.,;!?\r\n])|\s+(?:only|and|or|và|hoặc)\b))""")," & ").split(offerSeparator)
        fun multiple(part:String)=queryTerms(if (source) offerSubject(part) else part).count { ' ' in it }>1
        return parts.flatMap { part ->
            if (!multiple(part)) listOf(part) else part.split(Regex("""\s+với\s+""")).flatMap { piece ->
                if (multiple(piece)) piece.split(Regex("""(?=(?<![\p{L}\p{N}])(?:plan|tier|series|sku|model|gói|goi)[\s./:_‐‑–-]+(?:[a-z]|[0-9]+)(?![\p{L}\p{N}]))""")) else listOf(piece)
            }
        }
    }

    private val rateHeading=Regex("""^\s*((?:monthly|annual|yearly)\s+(?:prices?|pricing|rates?|fees?)|giá (?:hàng|mỗi) (?:tháng|năm))\s*:\s*""")
    private val sheetTitle=Regex("""^(?:(?:monthly|annual|yearly)\s+(?:prices?|pricing|rates?|fees?)|giá (?:hàng|mỗi) (?:tháng|năm))\s*:$""",RegexOption.IGNORE_CASE)
    private fun lastPriceHeading(body:String)=body.lineSequence().map { it.trim() }.lastOrNull { ':' in it && sheetTitle.matches(it) }
    private val currencyHeading=Regex("""^(?:currency\s*[:=]|(?:all\s+)?(?:prices?|fees?|costs?|rates?|amounts?|pricing)\s|giá\s)""",RegexOption.IGNORE_CASE)
    private fun currencyDefault(line:String)=line.endsWith(':') || currencyHeading.containsMatchIn(line)
    private fun sheetCurrency(line:String):Boolean {
        val code=currencyLine.matchEntire(line.lowercase())?.groupValues?.get(1) ?: return false
        return runCatching { java.util.Currency.getInstance(code.uppercase()) }.isSuccess
    }
    private val billingRule=Regex("""\b(?:vat|gst|tax(?:es)?|surcharges?|fees?|refund(?:s|able|ed|ing)?|discounts?|payment terms|due (?:on|within|in)|billed (?:monthly|annually|yearly))\b|thuế|phụ phí|hoàn tiền""")
    private fun sheetRestriction(line:String):Boolean {
        val value=normalizeSeats(line)
        return billingRule.containsMatchIn(value) || sheetCurrency(line) || seatLimits(value)!=null || seatCounts(value).isNotEmpty() || year.containsMatchIn(value) || customer.containsMatchIn(value)
    }
    private fun lastSheetCurrency(page:String,firstPage:Boolean):String? {
        var beforeRows=firstPage
        var currency:String?=null
        for (raw in page.lineSequence()) {
            val line=raw.trim()
            if (line.endsWith(':') && sheetTitle.matches(line)) beforeRows=true
            else if ((beforeRows || currencyDefault(line)) && sheetCurrency(line)) currency=line
            else if (beforeRows && queryTerms(line).any { ' ' in it }) beforeRows=false
        }
        return currency
    }
    private fun followingParts(source:Long,part:Long)=db.rawQuery("SELECT t.body FROM device_parts p JOIN device_text t ON t.docid=p.id WHERE p.source=? AND p.part>? ORDER BY p.part LIMIT 2",arrayOf(source.toString(),part.toString())).use { c ->
            buildString { while (c.moveToNext()) append(c.getString(0)) }
        }
    private fun pricePassage(original:String,source:Long,part:Long,wanted:List<String>,split:String?):String? {
        var body=original
        if (split!=null) {
            val code=split.substringAfter(' ')
            if (part==0L || !original.startsWith(code,ignoreCase=true)) return null
            val tail=db.rawQuery("SELECT t.body FROM device_parts p JOIN device_text t ON t.docid=p.id WHERE p.source=? AND p.part=?",arrayOf(source.toString(),(part-1).toString())).use { c ->
                if (!c.moveToFirst()) return null
                c.getString(0).lineSequence().last().trimStart()
            }
            if (tail.lastOrNull()?.isWhitespace()!=true || tail.any { !it.isLetter() && !it.isWhitespace() } || split !in queryTerms(tail+code)) return null
            body=tail+original
        }
        if (wanted.isEmpty() || queryTerms(body).none { it in wanted }) return if (split==null) original else null
        var heading:String?=null
        var currency:String?=null
        var rateFirst=false
        var checkEarlier=false
        val params=arrayOf(source.toString(),part.toString())
        if (part>0) db.rawQuery("SELECT t.body,p.part FROM device_parts p JOIN device_text t ON t.docid=p.id WHERE p.source=? AND p.part<? AND (p.part=0 OR instr(t.body,':')>0 OR instr(t.body,'=')>0 OR t.body LIKE '% in %' OR instr(t.body,'bằng')>0) ORDER BY p.part DESC",params).use { c ->
            while (c.moveToNext()) {
                val page=c.getString(0)
                val rate=if (checkEarlier || heading==null) lastPriceHeading(page) else null
                val declaration=if (checkEarlier || currency==null) lastSheetCurrency(page,c.getLong(1)==0L) else null
                if (rate==null && declaration==null) continue
                val following=followingParts(source,c.getLong(1))
                val lines=page.lines()
                fun block(title:String):List<String> {
                    val rest=lines.drop(lines.indexOfLast { it.trim()==title }+1).joinToString("\n")+following
                    return rest.lineSequence().map { it.trim() }.takeWhile {
                        !sheetTitle.matches(it) && queryTerms(it).none { key -> ' ' in key }
                    }.filter { it.isNotEmpty() }.toList()
                }
                if (checkEarlier) {
                    // A currency on the next page can still be part of this title's introduction.
                    if (declaration==null && (rate==null || block(rate).none(::sheetCurrency))) continue
                    heading=heading?.substringBefore('\n')
                    rateFirst=false
                    break
                }
                if (rate!=null) {
                    val intro=block(rate)
                    val terms=intro.takeWhile { !sheetCurrency(it) }
                    rateFirst=terms.size<intro.size
                    val position=lines.indexOfLast { it.trim()==rate }.coerceAtLeast(0)
                    val marker=lines.indexOfLast { it.trim()==declaration }
                    val replaced=currency!=null || marker>position
                    // A row before the first currency does not end the billing title's terms.
                    if (replaced && !rateFirst && terms.isNotEmpty()) {
                        rateFirst=lastSheetCurrency(lines.take(position).joinToString("\n"),c.getLong(1)==0L)==null
                        checkEarlier=rateFirst && c.getLong(1)>0L
                    }
                    heading=if (!rateFirst && replaced) rate else (listOf(rate)+terms).joinToString("\n")
                    val code=intro.getOrNull(terms.size)
                    if (currency==null && code!=null && (declaration==code || position>marker)) {
                        currency=(listOf(code)+intro.drop(terms.size+1).filter(::sheetRestriction)).joinToString("\n")
                    }
                }
                if (currency==null && declaration!=null) {
                    val terms=block(declaration).takeWhile { !sheetCurrency(it) }.filter(::sheetRestriction)
                    currency=(listOf(declaration)+terms).joinToString("\n")
                }
                if (!checkEarlier && heading!=null && currency!=null) break
            }
        }
        if (split!=null && heading==null && currency==null) return null
        if (heading==null && currency==null && lastPriceHeading(body)==null && lastSheetCurrency(body,part==0L)==null) {
            val lines=body.split('\n','\r','\u000c')
            val first=lines.first().trim()
            if (part>0 && sheetCurrency(first) && !currencyDefault(first)) body=lines.drop(1).joinToString("\n")
            val last=lines.lastOrNull { it.isNotBlank() } ?: return body
            if (!body.endsWith('\n') && !body.endsWith('\r') && !body.endsWith('\u000c') || !priceEvidence(last) || queryTerms(last).none { it in wanted }) return body
            val detail=followingParts(source,part).split('\n','\r','\u000c',limit=2).first().trim()
            if (!sheetCurrency(detail) || currencyDefault(detail)) return body
            var keep=false
            val excerpt=lines.filter { line ->
                val ids=queryTerms(line).filter { ' ' in it }
                if (ids.isNotEmpty()) keep=ids.any { it in wanted }
                keep && line.isNotBlank()
            }.joinToString("\n")
            return (excerpt+"\n"+detail).takeIf { it.toByteArray().size<=1200 }
        }
        val full=body+followingParts(source,part)
        if (part==0L && full==body) return body
        val rows=mutableListOf<String>()
        var selected=false
        val lead=mutableListOf<String>()
        var beforeRows=part==0L
        var billingIntro:Boolean?=null
        var offset=0
        var included:String?=null
        for (line in full.split('\n','\r','\u000c')) {
            val continuation=offset>=body.length
            offset+=line.length+1
            val clean=line.trim()
            if (clean.isEmpty()) continue
            val billing=sheetTitle.matches(clean)
            val starts=billingIntro!=null || beforeRows || currencyDefault(clean)
            if (billing || (starts && sheetCurrency(clean))) {
                if (continuation) break
                if (billing) { heading=clean; rateFirst=currency==null }
                else {
                    if (billingIntro==true || currency==null) rateFirst=true
                    else if (!rateFirst) heading=heading?.substringBefore('\n')
                    currency=clean
                }
                billingIntro=billing
                selected=false
                continue
            }
            val ids=queryTerms(line).filter { ' ' in it }
            val prefix = beforeRows && heading == null && currency == null && sheetRestriction(clean)
            if (ids.isEmpty() && billingIntro == null && !priceEvidence(clean)) {
                val recipient = offerRecipient(clean)
                if (selected && (clean.endsWith(":") || clean.endsWith("：")) && recipient != null) selected = false
                if (!selected && (prefix || recipient != null)) lead.add(clean)
            }
            if (ids.isNotEmpty()) {
                if (continuation) break
                if (ids.any { it in wanted }) rows.addAll(lead)
                lead.clear()
                beforeRows=false
                billingIntro=null
                selected=ids.any { it in wanted }
                if (selected) {
                    val context=(if (rateFirst) listOfNotNull(heading,currency) else listOfNotNull(currency,heading)).joinToString("\n")
                    if (context.isNotEmpty() && included!=context) rows.add(context)
                    included=context
                }
            }
            if (billingIntro==true) heading=heading+"\n"+clean
            else if (billingIntro==false && sheetRestriction(clean)) currency=currency+"\n"+clean
            if (selected) rows.add(line)
        }
        if (rows.isEmpty()) return body
        val excerpt=rows.joinToString("\n")
        if (excerpt.toByteArray().size<=1200) return excerpt
        val discount=Regex("""\bdiscounts?\b(?:\s*[:=]?\s*(?:(?:\p{Sc}|[a-z]{3})\s*)?[0-9]+(?:[.,][0-9]+)*(?:\s*(?:\p{Sc}|[a-z]{3}))?\s+off\b)?""")
        return excerpt.lines().filter { line ->
            val value=normalizeSeats(line)
            val remainder=discount.replace(value," ")
            value==remainder || queryTerms(line).any { ' ' in it } || sheetRestriction(remainder) || priceEvidence(remainder)
        }.joinToString("\n").takeIf { it.toByteArray().size<=1200 }
    }
    private val currencyLine=Regex("""^\s*(?:(?:all\s+)?(?:(?:prices?|fees?|costs?|rates?|amounts?|pricing)\s+(?:(?:are|is|shown|quoted|listed)\s+)*|(?:billed|charged|invoiced|payable|quoted)\s+)?in\s+|currency\s*[:=]\s*|(?:giá|thanh toán)\s+bằng\s+)([a-z]{3})\s*[:.]?\s*$""")
    private val alternative=Regex("""(?<!\b(?:plan|tier|model|series|sku|gói|goi))(?:/|\()\s*(?=(?:\p{Sc}\s*|[a-z]{3}\s*)?[0-9])""")
    private fun priceOptions(raw:String):List<String> {
        val prefix=raw.substringBefore('(')
        val clause=if (prefix!=raw && period(prefix)!=null && priceEvidence(prefix)) raw.replaceFirst("(","; (") else raw
        val options=mutableListOf<String>()
        var start=0
        val separators=alternative.findAll(clause).toList()
        for ((i,hit) in separators.withIndex()) {
            val left=clause.substring(start,hit.range.first)
            val next=hit.range.last+1
            val quote=clause.substring(next,separators.getOrNull(i+1)?.range?.first ?: clause.length).replace(Regex("""(?:;\s*)?\([^()]*\)""")," ").substringBefore('(')
            val freeSeats=Regex("""^\s*[0-9]+(?:\s*[-–]\s*[0-9]+)?[\s-]+(?:users?|seats?|người(?:\s+dùng)?)\s+(?:(?:is|are)\s+)?free\b(?:\s+\p{L}+ly)?(?=\s*(?:$|[).,;:]|(?:in|for|from|until|through|per|monthly|yearly|annually)\b))""").containsMatchIn(quote)
            if (!priceEvidence(left) || (!freeSeats && !priceEvidence(quote.replace(Regex("""\bfree\b""")," ")))) continue
            options.add(left)
            start=next
        }
        options.add(clause.substring(start))
        return options
    }
    private fun sourceClauses(text:String, offersOnly:Boolean=true): List<String> {
        val parts=mutableListOf<String>()
        val defaults=mutableMapOf<Int,String>()
        val rates=mutableMapOf<Int,String>()
        var heading:String?=null
        var rate:String?=null
        var rateTerms=""
        var currencyTerms=""
        var rateFirst=false
        var billingIntro:Boolean?=null
        val rows=text.replace(Regex("""([,;；][ \t]*)currency[ \t]*[:=][ \t]*(?=[a-z]{3}\b)""",RegexOption.IGNORE_CASE),"$1billed in ")
        for (clause in offerClauses(rows,source=offersOnly).flatMap(::priceOptions)) {
            val title=rateHeading.find(clause)
            if (title!=null) {
                rate=title.groupValues[1]
                rateTerms=""
                rateFirst=heading==null
                billingIntro=true
            }
            var part=if (title==null) clause else clause.substring(title.range.last+1)
            if (part.isBlank()) continue
            val code=currencyLine.matchEntire(part)?.groupValues?.get(1)?.takeIf { runCatching { java.util.Currency.getInstance(it.uppercase()) }.isSuccess }
            if (code!=null && (billingIntro!=null || currencyDefault(part.trim()) || parts.none { priceEvidence(it) || queryTerms(it).any { term -> ' ' in term } })) {
                if (billingIntro==true) rateFirst=true else if (!rateFirst) rateTerms=""
                currencyTerms=""
                billingIntro=false
                heading=code
                continue
            }
            if ((rate!=null || heading!=null) && queryTerms(part).any { ' ' in it }) {
                billingIntro=null
                part=rateTerms+currencyTerms+part
            } else if (billingIntro!=null && !priceEvidence(part) && sheetRestriction(part)) {
                if (billingIntro) rateTerms+=part+", " else currencyTerms+=part+", "
                continue
            }
            val quote=parts.lastOrNull()
            if (quote!=null && (code!=null || billed.containsMatchIn(part) || barePeriod(part)) &&
                queryTerms(part).none { ' ' in it } && !priceEvidence(part) && priceEvidence(quote) &&
                (code!=null || (period(part)!=null && period(quote)==null))) {
                if (code!=null) defaults[parts.lastIndex]=code else parts[parts.lastIndex]=quote+" "+part
                continue
            }
            if (heading!=null) defaults[parts.size]=heading
            if (rate!=null) rates[parts.size]=rate
            parts.add(part)
        }
        for ((i,code) in defaults) {
            val part=parts[i]
            if (priceEvidence(part) && !hasCurrencyAmount(part,fallback=code) && !Regex("""\b(?:in|bằng)\s+[a-z]{3}\b""").containsMatchIn(part)) parts[i]=part+" "+code
        }
        for ((i,title) in rates) {
            if (priceEvidence(parts[i]) && period(parts[i])==null) parts[i]=parts[i]+"; "+title
        }
        for (i in parts.indices) {
            val detail=parts[i]
            if (seatLimits(detail)==null || priceEvidence(detail) || sharedSubject.containsMatchIn(detail.trimStart()) || allPlans.containsMatchIn(detail.trimStart())) continue
            val next=parts.getOrNull(i+1)
            if (next!=null && queryTerms(next).none { ' ' in it } && priceEvidence(next) && seatLimits(next)==null && seatCounts(next).isEmpty()) {
                parts[i+1]=detail+"; "+next
                parts[i]=""
            } else if (i>0 && queryTerms(detail).none { ' ' in it } && priceEvidence(parts[i-1])) {
                parts[i-1]=parts[i-1]+"; "+detail
                parts[i]=""
            }
        }
        parts.removeAll { it.isEmpty() }
        val first=parts.indexOfFirst { part -> queryTerms(part).any { ' ' in it } }
        if (first<=0) return parts
        var start=first
        while (start>0) {
            val lead=parts[start-1]
            if (priceEvidence(lead) || (seatLimits(lead)==null && seatCounts(lead).isEmpty() && !year.containsMatchIn(lead) && !customer.containsMatchIn(lead))) break
            start--
        }
        return listOf(parts.subList(start,first+1).joinToString(", "))+parts.drop(first+1)
    }

    private val currencyCodes=java.util.Currency.getAvailableCurrencies().joinToString("|") { it.currencyCode.lowercase() }
    private val customer=Regex("""(?:^|\s)(?:for|cho|của)\s+(?!${allPlans.pattern}|${sharedSubject.pattern})(?!(?:up to|at most|at least|maximum(?: of)?|minimum(?: of)?|tối đa|tối thiểu|đến)\s+[0-9])(?!(?:plan|tier|series|sku|model|gói|goi)\s+(?:[a-z]|[0-9]+)(?![\p{L}\p{N}]))([\p{L}][\p{L}\p{M}\p{N}'’&-]*(?:\s+(?:&\s+)?[\p{L}][\p{L}\p{M}\p{N}'’&-]*){0,7}?)(?=\s+(?:(?:only|exclusively|(?:(?:và|&)\s+)?(?:(?:chưa|đã|không)\s+)?(?:bao\s+)?gồm\s+(?:vat|thuế)|(?:(?:and|&)\s+)?(?:exclud(?:es|ing)|includ(?:es|ing))\s+(?:vat|tax)|costs?|prices?|at|is|giá|pays?|in|with|for|per|from|monthly|annually|annual|yearly|mỗi|hàng)(?![\p{L}\p{N}])|(?:${currencyCodes})\s*[0-9]|[0-9\p{Sc}])|\s*(?:[?!.;,:]|$))""")
    private val year=Regex("""(?<![\p{Sc}\p{L}\p{N}])(?<!\b(?!all\b)(?:${currencyCodes})\s{1,8})(?<!\p{Sc}\s{1,8})(?:19|20)[0-9]{2}(?![\p{L}\p{N}]|\s*(?:users?|seats?|người|円|đ|(?:${currencyCodes})\b(?!\s*\d)|\p{Sc}(?!\s*\d)|/(?:mo|yr|month|year)))""")
    private val priceQuery=Regex("""\b(?:prices?|pricing|costs?|fees?|rates?|how much)\b|giá|bao nhiêu""",RegexOption.IGNORE_CASE)
    private val sharedPlan="""(?:plan|tier|gói|goi)\s+(?:[a-z]|[0-9]+)"""
    private val predicateSentence="""(?:(?!\.(?!(?<=\bpr\.)\s+(?:måned|år)(?![\p{L}\p{N}]))(?=\s|$))[^;!?。！？；\r\n])+"""
    private val sharedContinuation="""[.;!?。！？；\r\n]\s*(?:both|cả hai|chỉ cho|tối đa|tối thiểu|chưa gồm|chưa bao gồm)(?!\s+${sharedPlan}\b)\s+${predicateSentence}"""
    private val sharedPredicate=Regex("""(?:^|(?<=[.;:!?。！？；\r\n]))([ \t\u00a0]*(?:giá\s+(?:mua|bán)\s+)?)(?:(?:both|cả hai)\s+)?(${sharedPlan})\s+(?:and|or|và|hoặc)\s+(${sharedPlan})(?:\s*[:：]\s*|[\s\u00a0]+)(${predicateSentence}(?:${sharedContinuation})*)""")
    private fun offerSupports(text:String, unit:Period?, plans:Set<String>, requested:Map<String,Set<String>>, currency:List<String>, query:String): Boolean {
        val lek=Regex("""(?:(?<!\b[Ff][Oo][Rr]\s)|(?=ALL[ \t]+[0-9]{4}\s+(?i:(?:per|each|a|billed|charged|monthly|annual(?:ly)?|yearly))\b))\bALL[ \t]+(?=(?:19|20)[0-9]{2}\b)(?![0-9]{4}\s+(?i:(?:(?:monthly|annual|yearly)\s+)?(?:renewals?|orders?|users?|seats?|subscriptions?))\b)""")
        fun normalizeCode(value:String)=value.replace(lek) { hit ->
            val prefix=offerClauses(value.substring(0,hit.range.first)).lastOrNull().orEmpty()
            if (priceEvidence(prefix)) hit.value else "ALL"
        }
        val independentSubject=Regex("""^\s*(?:does|do|did|will|would|can|could|is|are)\s+(?!(?:it|they|either|both|this|that|these|those|i|we|you|each|one|any|all|there)\b)(?!(?:(?:the|my|our|your|their|its|a|an)\s+)?(?:(?:current|existing|same|first|second|new|selected|two)\s+)?(?:plans?|tiers?|subscriptions?|packages?|memberships?|options?|services?|products?|accounts?|one|former|latter|monthly|annual|yearly)\b(?!(?:\s+[\p{L}’\x27-]+){1,2}\s+(?:at|from|of)\s+\p{L}))""",RegexOption.IGNORE_CASE)
        val providerSubject=Regex("""\b(?:plans?|tiers?|subscriptions?|packages?|memberships?|options?|services?|products?|accounts?)(?:\s+(?:[a-z]|[0-9]+))?\s+(?:from|at|of)\s+(.+)""",RegexOption.IGNORE_CASE)
        val providerName=Regex("""^([\p{L}\p{N}\p{M}’\x27&-]+(?:\s+(?:&\s+)?\p{Lu}\p{Ll}[\p{L}\p{M}\p{N}’\x27-]*)*)""")
        fun provider(part:String)=providerSubject.find(part)?.groupValues?.get(1)?.let { providerName.find(it)?.groupValues?.get(1)?.lowercase() }
        val questions=query.split(Regex("""[!?。！？]|\.(?=\s)""")).dropWhile { queryTerms(it).none { key -> ' ' in key } }
        val named=questions.firstOrNull()?.let { provider(it) }
        val featureQuery=questions
            .filter { queryTerms(it).any { key -> ' ' in key } || (!independentSubject.containsMatchIn(it) && (named==null || (provider(it) ?: named)==named)) }.joinToString("; ").lowercase()
        val clients=mutableMapOf<String,String>()
        var target:String?=null
        var introductory:String?=null
        var offered:String?=null
        val byPlan=mutableMapOf<String,MutableList<String>>()
        val shared=mutableListOf<String>()
        val comparison=queryTerms(query).filter { ' ' in it }.toSet().size>1
        if (comparison || customer.containsMatchIn(query.lowercase())) for (clause in offerClauses(query)) {
            target=queryTerms(clause).firstOrNull { ' ' in it } ?: target
            if (target==null && clause.trim() in featureQuery) shared.add(clause)
            if (comparison && target!=null) byPlan.getOrPut(target) { mutableListOf() }.add(clause)
            val name=customer.find(clause)?.groupValues?.get(1)
            if (name!=null) {
                if (target!=null) clients[target]=name else introductory=name
            }
        }
        val allYears=year.findAll(normalizeCode(query).lowercase()).map { it.value }.toSet()
        val byIdentity=allYears.isNotEmpty() || introductory!=null || clients.isNotEmpty()
        val schedule=featureSchedule.containsMatchIn(featureQuery)
        if (!schedule && !comparison && !byIdentity && unit==null && requested.isEmpty() && currency.isEmpty()) return true
        var years=allYears
        var codes=currency
        var billing=unit
        val priced=priceEvidence(text)
        val asksPrice=priceQuery.containsMatchIn(query)
        val needsAmount=byIdentity && unit==null && currency.isEmpty() && asksPrice && priced
        val pending=plans.toMutableSet()
        var provisional=false
        val rawOffers = normalizeCode(java.text.Normalizer.normalize(text,java.text.Normalizer.Form.NFC)).lowercase()
        fun allowsSharedTerms(ids: List<String>, terms: String): Boolean {
            if (priceEvidence(terms)) return true
            val recipient = customer.find(terms)?.groupValues?.get(1)
            val cap = seatLimits(normalizeSeats(terms))
            for (label in ids) {
                if (label !in plans) continue
                val client = clients[label] ?: introductory
                if (client != null && recipient != null && client != recipient) return false
                if (cap != null && requested[label]?.none { it.toInt() in cap } == true) return false
            }
            return true
        }
        val singleClient = plans.singleOrNull()?.let { clients[it] ?: introductory }
        if (singleClient != null) {
            var excluded = false
            for (term in offerClauses(rawOffers,true)) {
                val ids = queryTerms(offerSubject(term)).filter { ' ' in it }
                val title = priceLine(term).replace(emphasis,"").trim().replaceFirst(listMarker,"")
                if (ids.isNotEmpty() && (!conditionalPlan.containsMatchIn(title) || priceEvidence(title))) {
                    if (excluded && ids.any { it in plans }) return false
                    break
                }
                if (priceEvidence(term)) break
                val intended = customer.find(term)?.groupValues?.get(1)
                if (intended != null && intended != singleClient) excluded = true
            }
        }
        for (match in sharedPredicate.findAll(rawOffers)) {
            val ids = queryTerms(match.groupValues[2]+" "+match.groupValues[3])
            if (!allowsSharedTerms(ids,match.groupValues[4])) return false
        }
        val offers=rawOffers.replace(sharedPredicate,"$1$2 $4;$3 $4")
        var plan:String?=null
        var limit:IntRange?=null
        var dates=emptySet<String>()
        var counts=emptySet<String>()
        val offersOnly = asksPrice || unit != null || currency.isNotEmpty() || requested.isNotEmpty()
        val clauses = sourceClauses(offers, offersOnly)
        fun subject(part: String) = queryTerms(if (offersOnly) offerSubject(part) else part).firstOrNull { ' ' in it }
        if (schedule) {
            val sections=mutableMapOf<String,MutableList<String>>()
            var currentId:String?=null
            for (part in clauses) {
                currentId=subject(part) ?: currentId
                if (currentId!=null) sections.getOrPut(currentId) { mutableListOf() }.add(part)
            }
            if (shared.isNotEmpty()) {
                val available=plans.flatMap { sections[it].orEmpty() }.joinToString(" ")
                if (featureSchedule.findAll(shared.joinToString(" ")).any { it.value !in available }) return false
            }
            for (id in plans) {
                val section=sections[id].orEmpty().joinToString(" ")
                val request=byPlan[id]?.joinToString(" ") ?: featureQuery
                if (featureSchedule.findAll(request).any { it.value !in section }) return false
            }
        }
        var previous: String? = null
        var joint = false
        var globalTerms = false
        for (part in clauses) {
            val id=subject(part)
            if (id!=null) {
                if (plan != id) previous = plan
                joint = false
                globalTerms = false
                if (plan!=null && provisional) pending.remove(plan)
                val terms=byPlan[id]?.joinToString("; ")
                val local=terms?.let { lookupTerms(it) }.orEmpty()
                codes=currency.filter { it in local }.ifEmpty { currency }
                years=terms?.let { year.findAll(it).map { hit -> hit.value }.toSet() }.orEmpty().ifEmpty { allYears }
                billing=unit ?: terms?.let { period(it)?.unit }
                plan=id; counts=emptySet(); limit=null; offered=null; dates=emptySet(); provisional=false
            } else if (globalTerms || allPlans.containsMatchIn(part.trimStart())) {
                globalTerms = true
                if (!allowsSharedTerms(plans.toList(),part)) return false
            } else if (previous != null && plan != null && (joint || sharedSubject.containsMatchIn(part.trimStart()))) {
                joint = true
                if (!allowsSharedTerms(listOf(previous,plan),part)) return false
            }
            val current=plan ?: continue
            if (current !in pending) continue
            val nextDates=if (years.isEmpty()) emptySet() else year.findAll(part).map { it.value }.toSet()
            val recipient=customer.find(part)?.groupValues?.get(1)
            val anotherPrice=(provisional || needsAmount) && priceEvidence(part)
            val yearHeading=dates.isNotEmpty() && part.trim() in nextDates
            if (provisional && (yearHeading || (anotherPrice && (current !in requested || counts.isNotEmpty() || limit!=null)))) {
                pending.remove(current)
                provisional=false
                continue
            }
            val sizes=seatCounts(part)
            val cap=seatLimits(part)
            val qualifiesPrice=provisional && !anotherPrice && (cap!=null || sizes.isNotEmpty() || nextDates.isNotEmpty() || recipient!=null) && period(part)==null
            if (!qualifiesPrice) {
                if (nextDates.isNotEmpty()) dates=nextDates
                offered=recipient ?: offered
            }
            val activeYears=nextDates.ifEmpty { dates }
            val activeClient=recipient ?: offered
            if (qualifiesPrice || cap!=null || sizes.isNotEmpty()) provisional=false
            if (sizes.isNotEmpty() || cap!=null) { counts=sizes; limit=cap }
            if (needsAmount && !anotherPrice && !qualifiesPrice) continue
            val wanted=requested[current]
            if (wanted!=null && counts.isNotEmpty() && counts.none { it in wanted }) continue
            val bounds=limit
            if (bounds!=null && wanted!=null && wanted.none { it.toInt() in bounds }) continue
            val client=clients[current] ?: introductory
            if (client!=null && activeClient!=null && client!=activeClient) continue
            if (!qualifiesPrice && codes.isNotEmpty() && lookupTerms(part).none { it in codes } && !hasCurrencyAmount(part,codes)) continue
            if (activeYears.isNotEmpty() && activeYears.none { it in years }) continue
            if (billing!=null && !qualifiesPrice && period(part,billing,priced || asksPrice)?.unit!=billing) continue
            if ((years.isNotEmpty() && activeYears.isEmpty()) || (client!=null && activeClient==null) ||
                (wanted!=null && counts.isEmpty() && limit==null)) provisional=true
            else pending.remove(current)
        }
        if (plan!=null && provisional) pending.remove(plan)
        return pending.isEmpty()
    }

    private fun seatsByPlan(text:String, ids:List<String>, question:Boolean=true, wanted:Map<String,Set<String>> = emptyMap()): Map<String,Set<String>> {
        val quantities=seatCounts(text)
        if (ids.isEmpty() || (quantities.isEmpty() && wanted.isEmpty())) return emptyMap()
        if (question && ids.size>1 && quantities.size==1 && Regex("""\bboth\s+(?:plans?|tiers?|models?)\b|\b(?:seats?|users?)\s+(?:each|for both)\b|\beach\s+(?:plan|tier|model)\b|cả hai|mỗi gói""").containsMatchIn(text.lowercase()) &&
            !Regex("""[?!.;]\s*\S""").containsMatchIn(text)) return ids.associateWith { quantities }
        val result=mutableMapOf<String,Set<String>>()
        val intro=mutableSetOf<String>()
        var plan:String?=null
        for (part in if (question) offerClauses(text) else sourceClauses(text)) {
            plan=queryTerms(if (question) part else offerSubject(part)).firstOrNull { ' ' in it } ?: plan
            val counts=seatCounts(part).toMutableSet()
            if (plan!=null && plan in wanted) {
                val bounds=seatLimits(part)
                if (bounds!=null) wanted[plan]?.filterTo(counts) { it.toInt() in bounds }
            }
            if (plan==null) intro+=counts
            else if (counts.isNotEmpty() && plan in ids) result[plan]=result[plan].orEmpty()+counts
        }
        if (result.isEmpty() && intro.isNotEmpty() && (ids.size==1 || question && Regex("""\b(?:both|each|compare|vs|versus)\b|cả hai|so sánh|^\s*(?:for|cho)\s+[0-9]+""").containsMatchIn(text.lowercase()))) {
            return ids.associateWith { intro }
        }
        return result
    }

    private fun queryTerms(question: String, directed: Boolean = false): List<String> {
        val folded = java.text.Normalizer.normalize(question,java.text.Normalizer.Form.NFKD)
            .lowercase().replace(Regex("\\p{M}"),"")
        val codes = labels.findAll(folded).map { it.groupValues[1]+" "+it.groupValues[2] }.toList()
        val focus = if (directed) question.trimStart().replace(draftPhrases, " ").ifBlank { question } else question
        val terms = lookupTerms(focus)
        val topics = if (terms.size > 1) terms.filterNot { it in fillerTerms } else terms
        val names = topics.filterNot { it in priceTerms }
        if (codes.isNotEmpty()) {
            val parts=codes.flatMap { it.split(" ") }.toSet()
            return codes + names.filterNot { it in parts }
        }
        return if (names.isNotEmpty() && topics.any { it in listOf("price","cost","gia","nhieu","much") }) names else topics
    }

    private data class PriceSubjects(val terms: Set<String>, val standalone: Set<String>, val priceList: Boolean)

    private fun offerSubject(raw: String): String {
        val line = raw.replace(emphasis,"")
        return prerequisite.find(line)?.let { line.substring(0,it.range.first) } ?: line
    }

    private fun priceLine(text: String) =
        java.text.Normalizer.normalize(text, java.text.Normalizer.Form.NFC).lowercase().trim()

    private val sharedPrices = Regex("""\b(?:both|all)\s+(?:prices?|offers?|quotes?|rates?|fees?)\b|(?:mọi|tất cả(?: các)?) (?:báo giá|mức giá|ưu đãi)""")
    private fun offerRecipient(s: String) = customer.find(priceLine(s).replace(emphasis,"").replace('，',','))?.groupValues?.get(1)
    private fun offerNamed(line: String) = queryTerms(offerSubject(priceLine(line))).any { ' ' in it }
    private data class ClientRow(val index: Int, val client: String, val subject: String)
    private fun clientSheet(text:String): Pair<List<String>,List<ClientRow>> {
        val lines = text.split(Regex("""[\r\n\f\u2028\u2029]+|(?<=[.!?。！？;；])\s+"""))
        val rows = lines.mapIndexedNotNull { index, line ->
            val client = offerRecipient(line) ?: return@mapIndexedNotNull null
            var following = index+1
            while (following < lines.size) {
                val value = priceLine(lines[following]).replace(emphasis,"")
                if (value.isNotEmpty() && !sheetTitle.matches(value) && !currencyLine.matches(value)) break
                following++
            }
            val next = lines.getOrNull(following)
            when {
                offerNamed(line) -> ClientRow(index,client,line)
                next != null && priceLine(line).replace(emphasis,"").trim().last() !in ".!?。！？;；,，" &&
                    offerNamed(next) && offerRecipient(next) == null -> ClientRow(index,client,next)
                else -> null
            }
        }
        return lines to rows
    }

    private fun clientOffers(text: String, query: String, targets: List<String> = emptyList()): String? {
        val (lines,rows) = clientSheet(text)
        // A standalone customer heading applies through the block, even to later plans.
        if (rows.none { it.subject != lines[it.index] } && rows.map { it.client }.distinct().size < 2) return text
        val scoped = targets.isEmpty() || rows.indices.any { i ->
            val row = rows[i]
            val end = if (row.subject == lines[row.index]) row.index+1 else rows.getOrNull(i+1)?.index ?: lines.size
            (row.index until end).any { queryTerms(offerSubject(priceLine(lines[it]))).any(targets::contains) }
        }
        val wanted = offerRecipient(query)
        val starts = rows.associate { it.index to it.client }
        val selected = mutableSetOf<Int>()
        val headings = mutableMapOf<String,Int>()
        var defaults = emptyMap<String,Int>()
        var lastPlan = -1
        var active: String? = null
        var grouped = false
        var applies = true
        for ((index,line) in lines.withIndex()) {
            val value = priceLine(line).replace(emphasis,"")
            if (sheetTitle.matches(value)) { headings["rate"] = index; continue }
            if (currencyLine.matches(value)) { headings["currency"] = index; continue }
            val named = offerNamed(line)
            if (index in starts) {
                if (index == rows.first().index) defaults = headings.toMap()
                // A header after the last plan can introduce this customer. Earlier
                // overrides belonged to the previous block, so restore sheet defaults.
                if (grouped) {
                    val fresh = headings.filterValues { it > lastPlan }
                    headings.clear()
                    headings.putAll(defaults)
                    headings.putAll(fresh)
                }
                active = starts[index]
                grouped = !named
                applies = true
            } else if (named && !grouped) active = null
            val allowed = active == null || (scoped && active == wanted)
            if (named) {
                lastPlan = index
                applies = targets.isEmpty() || queryTerms(offerSubject(value)).any(targets::contains)
                if (allowed && applies) selected.addAll(headings.values)
            }
            val shared = allPlans.containsMatchIn(value) || sharedSubject.containsMatchIn(value) || sharedPrices.containsMatchIn(value)
            if ((allowed && applies) || (shared && (!grouped || allowed) && offerRecipient(line) == null)) selected.add(index)
        }
        val result = lines.filterIndexed { index,_ -> index in selected }
        if (targets.isNotEmpty() && result.none { queryTerms(offerSubject(priceLine(it))).any(targets::contains) }) return null
        return result.joinToString("\n").trim()
    }

    private fun separatePlanPrices(text: String, simple: Boolean): Boolean {
        val (lines,rows) = clientSheet(text)
        if (rows.map { it.client }.distinct().size > 1 || (simple && rows.any { it.subject == lines[it.index] })) return true
        if (!simple) return false
        var offers = 0
        for (raw in text.split(Regex("""(?<=[.;；])\s+|[\r\n]+"""))) {
            val line = priceLine(raw).replace(emphasis,"").trim()
            if (line.isEmpty()) continue
            if (purchasePrice.containsMatchIn(line)) return false
            if (pricedPlan.matches(line) && priceEvidence(line)) offers++
            else if (!sharedSubject.containsMatchIn(line) && !allPlans.containsMatchIn(line)) return false
        }
        return offers > 1
    }

    private fun saleCondition(line: String) =
        billingRule.containsMatchIn(line) || policyStatement.containsMatchIn(line) ||
            seatLimits(normalizeSeats(line)) != null || seatCounts(line).isNotEmpty()

    private fun hasPlanLine(lines: Sequence<String>, ids: Collection<String>, matches: (String) -> Boolean): Boolean {
        var applies = false
        for (raw in lines) {
            val line = priceLine(raw)
            val labels = queryTerms(offerSubject(line)).filter { ' ' in it }
            if (labels.isNotEmpty()) applies = labels.any { it in ids }
            if (applies && matches(line)) return true
        }
        return false
    }

    private fun withoutCostAnnotations(raw: String): String? {
        val text = java.text.Normalizer.normalize(raw, java.text.Normalizer.Form.NFC)
        if (!purchasePrice.containsMatchIn(text.replace(emphasis,""))) return raw
        val result = StringBuilder()
        var start = 0
        for (match in annotation.findAll(text)) {
            val inside = priceLine(match.value).replace(emphasis,"").drop(1).dropLast(1).trim()
            if (!purchasePrice.containsMatchIn(inside)) continue
            if (!costValue.matches(inside)) return null
            result.append(text, start, match.range.first)
            start = match.range.last + 1
        }
        return result.append(text, start, text.length).toString()
    }

    private fun saleClauses(line: String): List<Pair<String, String>> {
        val parts = mutableListOf<Pair<String, String>>()
        var separator = ""
        var start = 0
        // Do not cut the recipient from a shared condition at an internal comma.
        val normalized = priceLine(line)
        val grouped = sharedSubject.containsMatchIn(normalized) || allPlans.containsMatchIn(normalized)
        var sentenceEnd = -1
        var shared = false
        for (hit in offerSeparator.findAll(line)) {
            if (grouped && (hit.value == "," || hit.value == "，" || hit.value.first().isWhitespace())) {
                if (hit.range.first >= sentenceEnd) {
                    sentenceEnd = sentenceBoundary.find(line, start)?.range?.first ?: line.length
                    val sentence = priceLine(line.substring(start, sentenceEnd))
                    shared = (sharedSubject.containsMatchIn(sentence) || allPlans.containsMatchIn(sentence)) &&
                        !purchasePrice.containsMatchIn(sentence) && queryTerms(sentence).none { ' ' in it }
                }
                if (shared && hit.range.first < sentenceEnd) continue
            }
            if (hit.value.first().isWhitespace() && planEnd.containsMatchIn(line.substring(start,hit.range.first)) &&
                planStart.containsMatchIn(line.substring(hit.range.last+1))) continue
            parts.add(separator to line.substring(start, hit.range.first))
            separator = hit.value
            start = hit.range.last + 1
        }
        parts.add(separator to line.substring(start))
        return parts
    }

    private fun offerLeads(clauses: List<Pair<String, String>>): BooleanArray {
        val attached = BooleanArray(clauses.size)
        var follows = false
        for (index in clauses.indices.reversed()) {
            val (separator, part) = clauses[index]
            val value = priceLine(part).replace(emphasis,"").trim().replaceFirst(listMarker,"")
            val named = queryTerms(offerSubject(value)).any { ' ' in it }
            if ((follows || index == clauses.lastIndex) && value.isNotEmpty() && value.last() !in ".!?。！？;；" &&
                !purchasePrice.containsMatchIn(value) && !saleTitle.containsMatchIn(value) &&
                !allPlans.containsMatchIn(value) && !sharedSubject.containsMatchIn(value) && !priceEvidence(value)) {
                attached[index] = if (named) follows && conditionalPlan.containsMatchIn(value)
                    else offerPrefix.containsMatchIn(value) || customer.containsMatchIn(value) || saleCondition(value)
            }
            follows = (separator == "," || separator == "，") && (named || attached[index])
        }
        return attached
    }

    private fun ownerLines(body: String): Sequence<String> = sequence {
        var paragraph = false
        var closing: Char? = null
        for (raw in body.splitToSequence(paragraphBreak)) {
            var line = java.text.Normalizer.normalize(raw, java.text.Normalizer.Form.NFC).trim()
            if (closing == null && paragraph && (line.isBlank() || ownerSection.containsMatchIn(line))) paragraph = false
            while (true) {
                if (closing == null && !paragraph) {
                    val claim = customerClaim.find(line)
                    if (claim == null) {
                        if (line.isNotBlank()) yield(line)
                        break
                    }
                    val prefix = line.substring(0,claim.range.first).trimEnd()
                    if (prefix.isNotBlank()) yield(prefix)
                    val wrapped = claim.value.first() in "“«\""
                    line = line.substring(if (wrapped) claim.range.first else claim.range.last + 1)
                    paragraph = !wrapped && line.none { it in "“«\"" } && (line.isEmpty() || line.last() !in ".!?。！？;；")
                }
                if (paragraph && closing == null && line.isNotEmpty() && line.first() in "“«\"") paragraph = false
                var resumed = false
                for ((index,mark) in line.withIndex()) {
                    if (closing == null && mark in ".!?。！？;；,，—–-") {
                        val next = line.substring(index + 1).trimStart()
                        if (ownerLabel.containsMatchIn(next)) {
                            paragraph = false
                            line = next
                            resumed = true
                            break
                        }
                    } else if (closing == null) {
                        closing = when (mark) {
                            '“' -> '”'
                            '«' -> '»'
                            '"' -> '"'
                            else -> null
                        }
                    } else if (closing == mark) {
                        closing = null
                        val separator = ownerAfterQuote.matchAt(line,index + 1)
                        if (separator != null) {
                            line = line.substring(separator.range.last + 1)
                            paragraph = false
                            resumed = true
                            break
                        }
                    }
                }
                if (!resumed) break
            }
        }
    }

    private fun priceVoice(body: String): String? = ownerLines(body)
        .map { it.trim() }
        .filterNot { exampleHeading.matches(priceLine(it)) || priceEvidence(it) }
        .joinToString("\n").takeIf { it.isNotBlank() }

    private val pairedOffer = Regex("""^([^\r\n\f\u2028\u2029:：,，;；]{1,160}[:：])[ \t]*(?:giá[ \t]+(?:mua|vốn|nội[ \t]+bộ)|internal[ \t]+(?:cost|price)|cost[ \t]+price)[ \t]*[:：]?[ \t]*(?:(?:[a-z]{3}|\p{Sc})[ \t]*)?[0-9][0-9.,]*[ \t]*(?:[a-z]{3}|\p{Sc}|đồng|đ)?[ \t]*(?:[,，;；·/][ \t]*|và[ \t]+|[.。][ \t]+|[.。]?[\r\n\f\u2028\u2029]+[ \t]*)(?=giá[ \t]+bán(?!\p{L})|$ENGLISH_SALE)""", setOf(RegexOption.IGNORE_CASE,RegexOption.MULTILINE))
    private val pairedCost = Regex("""^(\s*(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)\s*[:：]\s*)giá\s+(?:vốn|nội\s+bộ)(?=[^,，;；\n]*[,，;；]\s*giá\s+bán(?!\p{L}))""", RegexOption.IGNORE_CASE)
    private val internalBoundary = Regex("""(?<=[.!?。！？])\s+|[;；]\s*|[,，]\s*(?=(?:giá\s+bán|$ENGLISH_SALE|(?:giá\s+(?:vốn|nội\s+bộ)|internal\s+(?:price|cost)|cost\s+price))(?!\p{L}))""", RegexOption.IGNORE_CASE)
    private val internalAnnotation = Regex("""[ \t]*[(（]\s*(?:giá\s+(?:vốn|nội\s+bộ)|internal\s+(?:price|cost)|cost\s+price)(?!\p{L})[^()（）]*\d[^()（）]*[)）]""", RegexOption.IGNORE_CASE)
    private val internalCost = Regex("""(?<!\p{L})(?:giá\s+(?:vốn|nội\s+bộ)|internal\s+(?:cost|price)|cost\s+price)(?!\p{L})|[(（]\s*nội\s+bộ\s*[)）]""", RegexOption.IGNORE_CASE)
    private val closedCostList = Regex("""^giá\s+mua\s*[:：]\s*(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)\b.*[,，]\s*(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)\b.*[.。]$""")
    private fun salePassage(input: String, buying: Boolean, ids: List<String>, features: Boolean, query: String?): String? {
        // Resolve the speaker before splitting costs away from the rest of a sentence.
        val quoted = customerClaim.containsMatchIn(priceLine(input).replace(emphasis,""))
        val owned = if (quoted) ownerLines(input.replace(emphasis,"")).joinToString("\n") else input
        // Keep the entire subject before the colon when the next value is an explicit sale.
        val normalized = java.text.Normalizer.normalize(owned,java.text.Normalizer.Form.NFC)
        val paired = if (buying || !pairedOffer.containsMatchIn(normalized)) owned else normalized.replace(pairedOffer,"$1\n")
        val cleaned = if (!buying && internalCost.containsMatchIn(priceLine(paired))) {
            paired.lineSequence().flatMap { raw ->
                val line = raw.replace(pairedCost,"$1Giá mua")
                if (internalCost.containsMatchIn(line)) line.split(internalBoundary) else listOf(line)
            }.map { part ->
                if (!internalCost.containsMatchIn(part)) return@map part
                val publicPart = part.replace(internalAnnotation,"")
                if (!internalCost.containsMatchIn(publicPart) && priceEvidence(publicPart)) publicPart
                else "Giá mua:"
            }.joinToString("\n").trim()
        } else paired
        val body = if (query == null) cleaned else clientOffers(cleaned,query,ids) ?: return null
        if (body.isEmpty()) return null
        val text = priceLine(body).replace(emphasis,"")
        val otherPlans = ids.isNotEmpty() && queryTerms(text).any { ' ' in it && it !in ids }
        if (!quoted && !otherPlans && (buying || (!purchasePrice.containsMatchIn(text) && !mixedPriceTitle.containsMatchIn(text)))) return body
        val kept = mutableListOf<String>()
        val parents = mutableListOf<Boolean>()
        var inPurchase = false
        // A price list can wrap onto later lines before the next explicit sale.
        var purchaseOnly = false
        val qualifiers = mutableListOf<String>()
        var saleList = false
        var pendingHeading: String? = null
        var pendingPlan: String? = null
        var purchasePlan: String? = null
        var applies = true
        val recent = mutableListOf<String>()
        val rows = java.text.Normalizer.normalize(body, java.text.Normalizer.Form.NFC).replace(listWrap,"$1 ")
        var table = false
        var mixed = false
        var seenTarget = false
        for (owner in rows.lineSequence()) {
            if (!buying) {
                val value = priceLine(owner).replace(emphasis,"")
                if (mixedPriceTitle.containsMatchIn(value)) {
                    mixed = true
                    continue
                }
                if (mixed) {
                    val title = value.replaceFirst(listMarker,"")
                    if (purchasePrice.containsMatchIn(value)) continue
                    if (saleTitle.containsMatchIn(title) || planSaleTitle.containsMatchIn(title) || saleColumn.containsMatchIn(title)) {
                        mixed = false
                    } else if (!ownerLabel.containsMatchIn(title) || priceEvidence(title)) continue
                }
                if (table && value.isBlank()) continue
                if (value.none { it in ",，;；|\t" }) table = false
                else if (purchasePrice.containsMatchIn(value)) {
                    if (!priceEvidence(value)) table = true
                } else if (table) {
                    val title = value.replaceFirst(listMarker,"")
                    if (saleTitle.containsMatchIn(title) || planSaleTitle.containsMatchIn(title) || saleColumn.containsMatchIn(title)) table = false
                }
                if (table) continue
            }
            if (owner.isBlank()) continue
            val ownerLine = if (buying) owner else withoutCostAnnotations(owner) ?: return null
            val retained = StringBuilder()
            var inlineHeading: String? = null
            var beforeSubject = true
            val clauses = saleClauses(ownerLine)
            val leads = offerLeads(clauses)
            for ((index, entry) in clauses.withIndex()) {
                val (separator, part) = entry
                val clause = priceLine(part).replace(emphasis,"").trim().replaceFirst(listMarker,"")
                if (clause.isBlank()) continue
                val depth = markdownHeading.find(clause)?.value?.length ?: 0
                val labels = queryTerms(offerSubject(clause)).filter { ' ' in it }
                if (separator.isEmpty() || separator.first() in ".!?。！？;；") beforeSubject = true
                if (beforeSubject && leads[index]) {
                    qualifiers.add(part.trim())
                    inlineHeading = null
                    continue
                }
                if (labels.isNotEmpty()) beforeSubject = false
                val selling = saleTitle.containsMatchIn(clause) ||
                    (planSale.containsMatchIn(clause) && (priceEvidence(clause) ||
                        (labels.isNotEmpty() && (clause.endsWith(":") || clause.endsWith("：")))))
                if (saleList && labels.isNotEmpty() && depth > 0) parents.clear()
                saleList = depth == 0 && selling && priceHeading.matches(clause)
                if (depth > 0) {
                    while (parents.size < depth) parents.add(inPurchase)
                    while (parents.size > depth) parents.removeAt(parents.lastIndex)
                    inPurchase = (labels.isNotEmpty() && inPurchase) || (parents[depth-1] && (depth > 1 || labels.isNotEmpty()))
                    if (inPurchase) pendingHeading = null
                    if (!inPurchase && !selling) pendingPlan = null
                }
                if (selling && labels.isEmpty()) purchasePlan?.let { pendingPlan = "$it:" }
                purchasePlan = null
                if (priceHeading.matches(clause)) {
                    if (purchasePrice.containsMatchIn(clause)) qualifiers.clear()
                    inPurchase = !buying && purchasePrice.containsMatchIn(clause)
                    if (depth == 0 && inPurchase) parents.clear()
                    pendingHeading = if (inPurchase) null else part.trim()
                    purchaseOnly = false
                    inlineHeading = null
                    continue
                }
                if (labels.isNotEmpty()) {
                    for (label in labels) {
                        if (recent.lastOrNull() == label) continue
                        recent.add(label)
                        if (recent.size > 2) recent.removeAt(0)
                    }
                    pendingPlan = null
                    applies = ids.isEmpty() || labels.any { it in ids }
                    seenTarget = seenTarget || applies
                } else if (recent.isNotEmpty() && allPlans.containsMatchIn(clause)) {
                    applies = seenTarget
                } else if (recent.size == 2 && sharedSubject.containsMatchIn(clause)) {
                    applies = ids.isEmpty() || recent.any { it in ids }
                }
                val heading = sectionHeading.containsMatchIn(clause)
                val purchasing = purchasePrice.containsMatchIn(clause) && !selling
                if (selling || purchasing) {
                    purchaseOnly = !buying && purchasing
                    inlineHeading = if (applies) null else priceHeading.find(part.replace(emphasis,"").trimStart())?.value
                }
                if (selling) inPurchase = false
                if (!buying && purchasing) {
                    qualifiers.clear()
                    if (applies && labels.isNotEmpty()) {
                        val raw = java.text.Normalizer.normalize(part,java.text.Normalizer.Form.NFC)
                        purchasePlan = pricedPlan.matchEntire(raw.replace(emphasis,"").trim().replaceFirst(listMarker,""))?.groupValues?.get(1)
                    }
                    if (heading) {
                        if (applies && (customer.containsMatchIn(clause) || saleCondition(clause))) return null
                        if (depth == 0) parents.clear()
                        inPurchase = true
                        pendingHeading = null
                        if (applies && labels.isNotEmpty() && !priceEvidence(clause)) {
                            pendingPlan = part.trim().replace(Regex("""(?i)\bgiá\s+mua\b\s*"""),"").trim()
                        }
                    }
                    continue
                }
                if (ownerLabel.containsMatchIn(clause)) {
                    inlineHeading = null
                    purchaseOnly = false
                } else if (purchaseOnly && !priceEvidence(clause) && (saleCondition(clause) || "trả trước" in clause)) {
                    purchaseOnly = false
                }
                if (!applies) {
                    qualifiers.clear()
                    continue
                }
                if (purchaseOnly) continue
                val policy = labels.isNotEmpty() && ownerLabel.containsMatchIn(clause) &&
                    (!priceEvidence(clause) || policyAmount.containsMatchIn(clause))
                if (inPurchase && !policy) {
                    if ((heading || plainPlan.matches(clause)) && labels.isNotEmpty() && !priceEvidence(clause)) pendingPlan = part.trim()
                    continue
                }
                kept.addAll(qualifiers)
                qualifiers.clear()
                pendingPlan?.let { kept.add(it) }
                pendingPlan = null
                pendingHeading?.let { kept.add(it) }
                pendingHeading = null
                if (retained.isNotEmpty()) retained.append(separator)
                if (inlineHeading == null) retained.append(part)
                else {
                    retained.append(inlineHeading).append(' ').append(part.trimStart())
                    inlineHeading = null
                }
            }
            if (purchaseOnly && closedCostList.matches(priceLine(owner))) purchaseOnly = false
            if (retained.isNotEmpty()) kept.add(retained.toString().trim())
        }
        if (applies && !purchaseOnly && !inPurchase) kept.addAll(qualifiers)
        if ((quoted || (otherPlans && !features)) && ids.isNotEmpty() && !hasPlanLine(kept.asSequence(), ids) { line ->
            sellingPrice.containsMatchIn(line) || purchasePrice.containsMatchIn(line) ||
                saleCondition(line) || priceEvidence(line)
        }) return null
        return kept.joinToString("\n").takeIf { it.isNotBlank() }
    }

    private fun priceProduct(part: String) = part.replace(priceRecipient) { recipient ->
        val next = priceRequest.find(recipient.value)
        if (next == null) "" else {
            val prefix = recipient.value.substring(0, next.range.first).replaceFirst(recipientIntro, "")
            " " + prefix + recipient.value.substring(next.range.first)
        }
    }

    private fun saleConditionForPlan(body: String, id: String) =
        hasPlanLine(body.lineSequence(), listOf(id), ::saleCondition)

    private fun priceSubjects(query: String, topics: Set<String>, directed: Boolean, selling: Boolean, buying: Boolean, tableSale: Boolean): PriceSubjects {
        if (!directed && !selling) return PriceSubjects(topics, emptySet(), false)
        val pricing = priceRequest.containsMatchIn(query)
        val parts = if (directed) query.split(listSeparator) else listOf(query)
        val groups = parts.map { part ->
            val product = if (directed && pricing) priceProduct(part) else part
            lookupTerms(product.replace(saleVerb, " ")).filterNot {
                it !in topics || (selling && !tableSale && it == "ban") ||
                    (selling && buying && (it == "mua" || it == "va")) ||
                    (directed && pricing && (it == "hay" || it == "hoac"))
            }
        }.filter { it.isNotEmpty() }
        val terms = groups.flatten().toSet()
        val comparison = groups.size > 1
        val standalone = if (selling || (comparison && (pricing || terms.size == 2))) {
            groups.mapNotNull { group -> group.singleOrNull()?.takeIf { it.any(Char::isLetter) } }.toSet()
        } else emptySet()
        return PriceSubjects(terms, standalone, comparison && pricing)
    }

    fun recall(scope: String, question: String, drafting: Boolean = false): List<DeviceSource> {
        var knownLesson = false
        if (scope=="twin") {
            db.rawQuery("SELECT paused FROM twin_profile WHERE slot=1",null).use { if (it.moveToFirst() && it.getInt(0)!=0) return emptyList() }
            knownLesson = db.rawQuery("SELECT 1 FROM chat WHERE lesson_key=?1 UNION ALL SELECT 1 FROM import_lessons WHERE lesson_key=?1 LIMIT 1",
                arrayOf(PhoneTwinChat.lessonKey(question))).use { it.moveToFirst() }
        }
        if (knownLesson) return emptyList()
        val input=question.take(2048)
        val search=java.text.Normalizer.normalize(input,java.text.Normalizer.Form.NFC).replace(article," ")
        val normalized = java.text.Normalizer.normalize(search, java.text.Normalizer.Form.NFC).lowercase().trim()
        val directed = draftRequest.containsMatchIn(normalized)
        val spellings = banSpellings.findAll(normalized).map { it.value }.toSet()
        val sellingIntent = ("bán" in spellings && priceRequest.containsMatchIn(normalized)) ||
            Regex("""\b$ENGLISH_SALE""").containsMatchIn(normalized)
        val buyingIntent = purchaseRequest.containsMatchIn(normalized)
        val onlySelling = sellingIntent && (spellings - "bạn").size == 1
        val raw = queryTerms(if (directed) normalized else search, directed)
        val requestedPeriod=period(search)
        val features=featureSchedule.findAll(search.lowercase()).map { it.value }.toList()
        val ids=raw.take(12).filter { ' ' in it }
        val filterPrices = sellingIntent || (ids.isNotEmpty() && purchasePrice.containsMatchIn(normalized))
        val singlePrice = ids.size == 1 && Regex("""(?i)\b(?:prices?|pricing|costs?|how much)\b""").containsMatchIn(normalized)
        val byClient = ids.size == 1 ||
            (ids.size > 1 && offerClauses(normalized).mapNotNull(::offerRecipient).distinct().size == 1)
        val requestedSeats=seatsByPlan(search,ids)
        val counts=requestedSeats.values.flatten().toSet()
        val cleaned=requestedPeriod?.let { queryTerms(it.rest, directed).filterNot { it in priceTerms || it in fillerTerms } } ?: raw
        val topics=(ids + cleaned.filter { ' ' !in it }).distinct().take(12)
        val generic=requestedPeriod!=null && topics.isEmpty() && Regex("price|cost|how much|giá|bao nhiêu").containsMatchIn(search.lowercase())
        val aliases=if (!generic) emptyList() else listOf("price","pricing","cost","costs","gia") +
            if (requestedPeriod.unit==Period.MONTH) listOf("monthly","month","mo","thang") else listOf("annual","year","yearly","yr","nam")
        val terms=(topics+raw+aliases).distinct()
        val topic=topics.filterNot {
            requestedSeats.isNotEmpty() && (it in counts || it in listOf("seat","seats","user","users","nguoi","dung"))
        }.toSet()
        val tableSale = sellingIntent && "bàn" in spellings
        val products = priceSubjects(normalized, topic, directed, sellingIntent, buyingIntent, tableSale)
        val subjects=if (ids.isEmpty()) thaiSubjects(requestedPeriod?.rest ?: search) else emptySet()
        val names=if (subjects.isEmpty()) emptyList() else topics.filter {
            it.matches(Regex("[a-z]{2,}")) && it !in listOf("vs","versus","compare","or","and","price","cost") &&
                runCatching { java.util.Currency.getInstance(it.uppercase()) }.isFailure
        }
        val chunks=search.split(Regex("""[^\p{L}]+"""))
        val currency=if (ids.isEmpty()) emptyList() else chunks.mapIndexedNotNull { i,token ->
            if (token.length!=3) return@mapIndexedNotNull null
            val code=if (token.lowercase()!="all" && i>0 && chunks[i-1].lowercase() in listOf("in","bằng")) token.uppercase() else token
            runCatching { java.util.Currency.getInstance(code).currencyCode.lowercase() }.getOrNull()
        }
        val words=terms.take(12).sortedByDescending { it.length }.map { "\"$it\"" }
        val query="SELECT s.scope,s.name,s.kind,t.body,t.docid,p.source,p.part,s.size FROM device_sources s JOIN device_parts p ON s.id=p.source JOIN device_text t ON p.id=t.docid WHERE s.scope IN (?,?) AND "
        val found=linkedSetOf<DeviceSource>()
        val scores=linkedMapOf<DeviceSource,Set<String>>()
        val possessive=mutableSetOf<DeviceSource>()
        val recency=mutableMapOf<DeviceSource,Long>()
        val sized=mutableMapOf<DeviceSource,MutableSet<String>>()
        val capacityConflicts=mutableSetOf<DeviceSource>()
        fun collect(condition: String, value: String? = null, ranked: Boolean = false, split:String?=null) {
            val params = listOfNotNull(value).toTypedArray()
            val seen=mutableSetOf<DeviceSource>()
            db.rawQuery(query+condition,arrayOf(scope,if (scope=="ken") "personal" else scope,*params)).use { c ->
                while (found.size<4 && c.moveToNext()) {
                    val passage=pricePassage(c.getString(3),c.getLong(5),c.getLong(6),ids,split) ?: continue
                    val kind=c.getString(2)
                    val excerpt = if (filterPrices || (ids.size == 1 && separatePlanPrices(passage,singlePrice))) {
                        val features = !filterPrices && !singlePrice
                        val selected = salePassage(passage, buyingIntent || features, ids, features, if (byClient) normalized else null) ?: continue
                        if (byClient) clientOffers(selected,normalized) ?: continue else selected
                    } else passage
                    if (PhoneTwinSensitive.blocks(passage)) continue
                    val unrelated = sellingIntent && ids.isEmpty() && products.terms.isNotEmpty() &&
                        priceEvidence(excerpt) && lookupTerms(excerpt).none {
                            it in products.terms && (it != "ban" || !tableSale || banSpellings.findAll(priceLine(excerpt)).any { form -> form.value == "bàn" })
                        }
                    if (kind == "text" && sellingIntent && products.terms.isNotEmpty() &&
                        Regex("""(?:lịch họp|\bmeeting\b)""").containsMatchIn(priceLine(excerpt)) &&
                        Regex("""\d{1,2}:\d{2}""").containsMatchIn(excerpt) && !priceEvidence(excerpt) &&
                        !saleCondition(priceLine(excerpt)) && !priceRequest.containsMatchIn(priceLine(excerpt)) &&
                        lookupTerms(excerpt).none { it in products.terms }) continue
                    val bodyText = when {
                        unrelated && kind == "skill" && !ranked -> priceVoice(excerpt) ?: continue
                        unrelated -> continue
                        else -> excerpt
                    }
                    if (bodyText.toByteArray().size > 1200) continue
                    val row=DeviceSource(c.getString(0),c.getString(1),kind,bodyText)
                    if (row in found || !seen.add(row)) continue
                    if (ranked) {
                        if (row in scores) continue
                        val rate=if (requestedPeriod==null) null else period(row.text,requestedPeriod.unit)
                        val body=rate?.rest ?: row.text
                        val context=lookupTerms(body).toMutableSet()
                        if (row.kind == "document" && sellingIntent) {
                            val text = java.text.Normalizer.normalize(body, java.text.Normalizer.Form.NFC).lowercase()
                            val forms = banSpellings.findAll(text).map { it.value }.toSet()
                            if ((tableSale && "bàn" !in forms) || (onlySelling && "bán" !in forms && "ban" !in forms)) {
                                context.remove("ban")
                                if (ids.isEmpty() && topic.none { it in context }) continue
                            }
                        }
                        if (row.kind=="document" && subjects.isNotEmpty() && names.none { it in context }) {
                            val termsInSource=thaiSubjects(body)
                            if (termsInSource.none { it in subjects }) {
                                if (subjects.none { it.startsWith("ของ") && it.removePrefix("ของ") in termsInSource }) continue
                                possessive.add(row)
                            }
                        }
                        if (row.kind!="skill" && ids.isEmpty() && features.any { !row.text.contains(it,ignoreCase=true) }) continue
                        if (generic && row.kind!="skill" && !priceEvidence(row.text)) continue
                        if (ids.isNotEmpty()) {
                            val sourceIds=queryTerms(body).filter { ' ' in it }
                            context.addAll(sourceIds)
                            if (ids.none { it in context }) continue
                            if (!offerSupports(row.text,requestedPeriod?.unit,sourceIds.intersect(ids.toSet()),requestedSeats,currency,search)) {
                                // A complete, standalone cap is evidence against quoting a general
                                // price above it. Never infer this from a fragment or a priced tier.
                                if (!sellingIntent || buyingIntent || ids.size != 1 || requestedPeriod != null || currency.isNotEmpty() ||
                                    kind == "skill" || row.text != c.getString(3) || row.text.toByteArray().size != c.getInt(7)) continue
                                val wanted = requestedSeats[ids.single()] ?: continue
                                val cap = standaloneCap.matchEntire(priceLine(row.text).replace(emphasis,"").replaceFirst(listMarker,""))
                                    ?.groupValues?.get(1)?.toIntOrNull() ?: continue
                                if (wanted.isEmpty() || wanted.any { it.toInt() <= cap }) continue
                                capacityConflicts.add(row)
                            }
                            if (requestedSeats.isNotEmpty()) {
                                val offered=seatsByPlan(row.text,sourceIds,question=false,wanted=requestedSeats)
                                var mismatch=false
                                for ((label,requested) in requestedSeats) {
                                    val available=offered[label] ?: continue
                                    if (available.none { it in requested }) { mismatch=true; break }
                                    sized.getOrPut(row) { mutableSetOf() }.add(label)
                                }
                                if (mismatch) continue
                            }
                        }
                        if (requestedPeriod!=null && (row.kind!="skill" || ids.isNotEmpty())) {
                            if (rate!=null && rate.unit!=requestedPeriod.unit) continue
                            if (rate==null && (ids.isNotEmpty() || topic.isEmpty())) continue
                            if (topic.isNotEmpty() && topic.none { it in context }) continue
                        }
                        if (row.kind == "document" && ids.isEmpty() && (sellingIntent || products.priceList) &&
                            products.terms.isNotEmpty() && context.none { it in products.terms }) continue
                        if (sellingIntent && buyingIntent) {
                            context.remove("va")
                            if (context.remove("mua")) context.add("ban")
                        }
                        val matches = context.intersect(topic)
                        recency[row]=c.getLong(4)
                        scores[row]=matches + if (rate==null) emptySet() else setOf("@rate")
                    } else found.add(row)
                }
            }
        }
        val guidance = ids.isEmpty() && (scope!="twin" || drafting)
        if (guidance) collect("p.part=0 AND s.kind='skill' ORDER BY s.id DESC LIMIT 1")
        if (words.size>1) collect("device_text MATCH ? ORDER BY t.docid DESC LIMIT 8",words.joinToString(" AND "),ranked=true)
        for (word in words) {
            if (found.size>=4) break
            val limit=if (' ' in word && (requestedPeriod!=null || currency.isNotEmpty() || requestedSeats.isNotEmpty())) 32 else 8
            collect("device_text MATCH ? ORDER BY t.docid DESC LIMIT $limit",word,true)
            if (' ' !in word) collect("p.id IN (SELECT docid FROM device_terms WHERE device_terms MATCH ?) ORDER BY t.docid DESC LIMIT 8",word,true)
        }
        for (id in ids) {
            val code=id.substringAfter(' ')
            collect("device_text MATCH ? AND p.part>0 ORDER BY t.docid DESC LIMIT 8","\"$code\"",true,id)
        }
        if (possessive.isNotEmpty() && scores.keys.any { it.kind=="document" && it !in possessive }) {
            scores.keys.removeAll(possessive)
        }
        val specific = words.size > 1 && scores.values.any {
            it.size >= 3 || (it.size >= 2 && (words.size == 2 || products.priceList || "@rate" in it))
        }
        val templates=mutableListOf<Pair<DeviceSource,Set<String>>>()
        val repeats=mutableListOf<DeviceSource>()
        val ranked=scores.entries.sortedWith(compareByDescending<Map.Entry<DeviceSource,Set<String>>> { it.value.size }
            .thenByDescending { recency[it.key] })
        val reserved=mutableSetOf<DeviceSource>()
        val eligible=if (ids.isEmpty()) {
            val unsegmented=Regex("""[\u0e80-\u0eff\u1000-\u109f\u1780-\u17ff]""").containsMatchIn(search)
            val bestMatch=ranked.firstOrNull()?.value?.size ?: 0
            ranked.filterNot {
                it.key.kind=="document" && if (unsegmented && bestMatch>=2) it.value.size<bestMatch
                else specific && it.value.size==1 && it.value.single() !in products.standalone
            }
        } else {
            val groups=ids.map { id ->
                val matching=ranked.filter { id in it.value }
                val pool = when {
                    sellingIntent && buyingIntent -> {
                        fun productScore(hit: Map.Entry<DeviceSource, Set<String>>) = hit.value.count { it !in ids && it != "ban" }
                        val best = matching.maxOfOrNull(::productScore)
                        matching.filter { productScore(it) == best }
                    }
                    sellingIntent -> matching
                    else -> {
                        val unquoted = matching.filterNot { customerClaim.containsMatchIn(priceLine(it.key.text)) }
                        if (unquoted.size != matching.size && unquoted.any {
                            policyStatement.containsMatchIn(it.key.text.lowercase())
                        }) unquoted else matching
                    }
                }
                val priced = if (!sellingIntent || "ban" !in topic) emptySet() else pool.filter { hit ->
                    val text = java.text.Normalizer.normalize(hit.key.text, java.text.Normalizer.Form.NFC)
                    priceEvidence(text) && !purchasePrice.containsMatchIn(text)
                }.toSet()
                fun strength(hit: Map.Entry<DeviceSource, Set<String>>) = hit.value.count { it !in ids }
                val rawBest = pool.maxOfOrNull(::strength) ?: 0
                val saleMatches = if (!sellingIntent) emptySet() else pool.filter {
                    "ban" in it.value && strength(it) == rawBest
                }.map { it.value - ids - "ban" }.toSet()
                val relevant = pool.filter {
                    val score = strength(it)
                    score == rawBest || (score + 1 == rawBest && "ban" !in it.value &&
                        (it.value - ids) in saleMatches && (it in priced || saleConditionForPlan(it.key.text, id)))
                }
                // A matching seat limit alone must not displace the actual quote.
                val exact = relevant.filter { sized[it.key]?.contains(id)==true }
                val exactOffers = exact.filter { hasPlanLine(it.key.text.lineSequence(),listOf(id),::priceEvidence) }
                val conflicts = matching.filter { it.key in capacityConflicts }
                if (conflicts.isNotEmpty()) return@map conflicts + exactOffers
                val group = if (exact.isEmpty() || (sellingIntent && exactOffers.isEmpty())) relevant else exact
                if (priced.isEmpty()) group else group.sortedByDescending { it in priced }
            }
            groups.mapNotNullTo(reserved) { it.firstOrNull()?.key }
            val winners=groups.flatten().toSet()
            (groups.mapNotNull { it.firstOrNull() } + ranked.filter { it in winners }).distinct()
        }
        if (scope=="twin" && drafting && ids.isNotEmpty() && eligible.isNotEmpty()) {
            db.rawQuery(query+"p.part=0 AND s.kind='skill' ORDER BY s.id DESC LIMIT 1",arrayOf(scope,scope)).use { c ->
                if (c.moveToFirst()) {
                    val original=c.getString(3)
                    val style=if (filterPrices) priceVoice(original) else original
                    if (style!=null && !PhoneTwinSensitive.blocks(original) && style.lowercase().replace(Regex("""[0-9]{1,4}\s*(?:sentences?|words?|lines?|paragraphs?|bullets?|characters?|câu|từ|dòng|đoạn|ký tự)(?![\p{L}\p{N}])"""),"").none { it.isDigit() } && queryTerms(style).none { ' ' in it })
                        found.add(DeviceSource(scope,c.getString(1),"skill",style))
                }
            }
        }
        for ((row,_) in eligible) {
            if (found.size==4) break
            val terms=lookupTerms(row.text).toSet()
            val similar=row !in reserved && terms.size>=5 && templates.any { (other,prior) ->
                row.scope==other.scope && row.kind==other.kind &&
                    terms.intersect(prior).size*5 >= maxOf(terms.size,prior.size)*4 &&
                    terms.all { term -> term.none { it.isDigit() } || term in prior }
            }
            if (similar) repeats.add(row)
            else { templates.add(row to terms); found.add(row) }
        }
        found.addAll(repeats.take(4-found.size))
        if (guidance) collect(if (scope=="twin") "p.part=0 AND s.kind='text' ORDER BY s.id DESC LIMIT 4"
            else "p.part=0 AND s.kind IN ('skill','text') ORDER BY s.id DESC LIMIT 4")
        return found.toList()
    }
}
