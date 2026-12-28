package com.openmausbot.companion.storage

import android.database.sqlite.SQLiteDatabase
import android.util.Base64
import com.openmausbot.companion.core.DeviceSource
import java.security.MessageDigest
import org.json.JSONArray
import org.json.JSONObject

internal class DeviceMemory(private val db: SQLiteDatabase) {
    companion object {
        private val fillerTerms = "the an it my our your its me we this that these those is are of for in to at on do does how can could would what when where which who why with and please la cua cho toi xin hoi thi nhu nao co khong".split(" ").toSet()
        private val priceTerms = setOf("price","pricing","cost","costs","plan","package","much","gia","goi","bao","nhieu")
        private val labels = Regex("""(?<![\p{L}\p{N}])(goi|plan|tier|model|series|sku)[\s./:_‐‑–-]+([a-z]|\d+)(?![\p{L}\p{N}])""")
        private val monthlyRate = Regex("""(?:\bmonthly|\b(?:per|a|each)\s+month(?!\s+ago\b)|/\s*(?:mo|month|tháng)|\b(?:mỗi|hàng|hằng|theo)\s+tháng|\b(?:một|1)\s+tháng(?!\s+(?:[0-9]|trước|sau|qua|nữa)))\b""")
        private val annualRate = Regex("""(?:\b(?:annual(?:ly)?|yearly)|\b(?:per|a|each)\s+(?:year|annum)(?!\s+ago\b)|/\s*(?:yr|year|năm)|\b(?:mỗi|hàng|hằng|theo)\s+năm|\b(?:một|1)\s+năm(?!\s+(?:[0-9]|trước|sau|qua|nữa)))\b""")
        private val article = Regex("""\b(?:[Pp]lan|[Mm]odel)\s+an?(?!\s+(?:costs?|pric(?:e|ing)|fees?|in|for|from|of|on|at|with|per|usd|eur|vnd|(?:monthly|annual(?:ly)?|yearly|renewal)(?=\s+(?:costs?|pric(?:e|ing)|fees?|rates?|charges?|(?:with(?:out)?|before|after|incl(?:uding)?|plus|in|per|for)\s+(?:[A-Z]{3}|usd|eur|vnd|gbp|vat|gst|\d+|tax(?:es)?|fees?|discounts?|seats?|users?))\b|\s*(?:[?.!,]|$)))\b)(?=\s+\p{L})""")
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
        for (run in Regex("[\\u3040-\\u30ff\\u3400-\\u9fff]{2,}").findAll(normalized)) {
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
                if (size>960 && Character.isWhitespace(point)) break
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
    private data class Rate(val unit:Period, val phrase:String)
    private fun period(text: String): Rate? {
        val value=java.text.Normalizer.normalize(text,java.text.Normalizer.Form.NFKC).lowercase().replace('_',' ')
        val monthly=monthlyRate.find(value)
        val annual=annualRate.find(value)
        if (monthly!=null && annual==null) return Rate(Period.MONTH,monthly.value)
        if (annual!=null && monthly==null) return Rate(Period.YEAR,annual.value)
        return null
    }

    private val seatRange=Regex("""(?:\b(?:up to|at least|at most|to|through|tối đa|tối thiểu|đến)|[0-9]\s*[-–—])\s+[0-9]+""")
    private val seats=Regex("""(?:^|[^\p{L}\p{N}.,+–—-])([0-9]{1,7})[\s-]+(?:users?|seats?|người(?:\s+dùng)?)(?![\p{L}\p{N}])""")
    private fun seatCounts(text:String): Set<String> {
        val value=java.text.Normalizer.normalize(text,java.text.Normalizer.Form.NFC).lowercase().replace(seatRange," ")
        return seats.findAll(value).map { it.groupValues[1] }.toSet()
    }

    private fun queryTerms(question: String): List<String> {
        val folded = java.text.Normalizer.normalize(question,java.text.Normalizer.Form.NFKD)
            .lowercase().replace(Regex("\\p{M}"),"")
        val codes = labels.findAll(folded).map { it.groupValues[1]+" "+it.groupValues[2] }.toList()
        val terms = lookupTerms(question)
        val topics = if (terms.size > 1) terms.filterNot { it in fillerTerms } else terms
        val names = topics.filterNot { it in priceTerms }
        if (codes.isNotEmpty()) {
            val parts=codes.flatMap { it.split(" ") }.toSet()
            return codes + names.filterNot { it in parts }
        }
        return if (names.isNotEmpty() && topics.any { it in listOf("price","cost","gia","nhieu","much") }) names else topics
    }

    fun recall(scope: String, question: String, drafting: Boolean = false): List<DeviceSource> {
        var knownLesson = false
        if (scope=="twin") {
            db.rawQuery("SELECT paused FROM twin_profile WHERE slot=1",null).use { if (it.moveToFirst() && it.getInt(0)!=0) return emptyList() }
            knownLesson = db.rawQuery("SELECT 1 FROM chat WHERE lesson_key=?1 UNION ALL SELECT 1 FROM import_lessons WHERE lesson_key=?1 LIMIT 1",
                arrayOf(PhoneTwinChat.lessonKey(question))).use { it.moveToFirst() }
        }
        if (knownLesson) return emptyList()
        val search=question.take(2048).replace(article," ")
        val terms=queryTerms(search)
        val requestedPeriod=period(search)
        val rateWords=requestedPeriod?.let { lookupTerms(it.phrase) }.orEmpty()
        val topic=terms.take(12).filterNot { it in rateWords }
        val ids=terms.take(12).filter { ' ' in it }
        val requestedSeats=if (ids.isEmpty()) emptySet() else seatCounts(search)
        val currency=if (ids.isEmpty()) emptyList() else Regex("""\b[A-Z]{3}\b""").findAll(search)
            .mapNotNull { runCatching { java.util.Currency.getInstance(it.value).currencyCode.lowercase() }.getOrNull() }.toList()
        val words=terms.take(12).sortedByDescending { it.length }.map { "\"$it\"" }
        val query="SELECT s.scope,s.name,s.kind,t.body,t.docid FROM device_sources s JOIN device_parts p ON s.id=p.source JOIN device_text t ON p.id=t.docid WHERE s.scope IN (?,?) AND "
        val found=linkedSetOf<DeviceSource>()
        val scores=linkedMapOf<DeviceSource,Set<String>>()
        val recency=mutableMapOf<DeviceSource,Long>()
        fun collect(condition: String, value: String? = null, ranked: Boolean = false) {
            val params = listOfNotNull(value).toTypedArray()
            val seen=mutableSetOf<DeviceSource>()
            db.rawQuery(query+condition,arrayOf(scope,if (scope=="ken") "personal" else scope,*params)).use { c ->
                while (found.size<4 && c.moveToNext()) {
                    val row=DeviceSource(c.getString(0),c.getString(1),c.getString(2),c.getString(3))
                    if (row in found || !seen.add(row) || PhoneTwinSensitive.blocks(row.text)) continue
                    if (ranked) {
                        if (row in scores) continue
                        val context=lookupTerms(row.text).toMutableSet()
                        if (ids.isNotEmpty()) {
                            context.addAll(queryTerms(row.text).filter { ' ' in it })
                            if (ids.none { it in context } || (currency.isNotEmpty() && currency.none { it in context })) continue
                            if (requestedSeats.isNotEmpty()) {
                                val counts=seatCounts(row.text)
                                if (counts.isNotEmpty() && counts.none { it in requestedSeats }) continue
                            }
                        }
                        if (requestedPeriod!=null && (row.kind=="document" || ids.isNotEmpty())) {
                            val sourcePeriod=period(row.text)
                            if (sourcePeriod!=null) {
                                if (sourcePeriod.unit!=requestedPeriod.unit) continue
                                context.addAll(rateWords)
                            }
                            if (topic.isNotEmpty() && topic.none { it in context }) continue
                        }
                        recency[row]=c.getLong(4)
                        scores[row]=context.intersect(terms.take(12).toSet())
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
        val specific=words.size>1 && scores.values.any { it.size>=minOf(3,words.size) }
        val templates=mutableListOf<Pair<DeviceSource,Set<String>>>()
        val repeats=mutableListOf<DeviceSource>()
        val ranked=scores.entries.sortedWith(compareByDescending<Map.Entry<DeviceSource,Set<String>>> { it.value.size }
            .thenByDescending { recency[it.key] })
        val eligible=if (ids.isEmpty()) {
            ranked.filterNot { specific && it.key.kind=="document" && it.value.size==1 }
        } else {
            // Select each requested plan's strongest evidence before ties.
            val groups=ids.map { id -> ranked.filter { id in it.value } }
            val winners=groups.flatMap { group -> group.takeWhile { it.value.size==group.first().value.size } }.toSet()
            (groups.mapNotNull { it.firstOrNull() } + ranked.filter { it in winners }).distinct()
        }
        if (scope=="twin" && drafting && ids.isNotEmpty() && eligible.isNotEmpty()) {
            db.rawQuery(query+"p.part=0 AND s.kind='skill' ORDER BY s.id DESC LIMIT 1",arrayOf(scope,scope)).use { c ->
                if (c.moveToFirst()) {
                    val style=c.getString(3)
                    if (!PhoneTwinSensitive.blocks(style) && style.none { it.isDigit() } && queryTerms(style).none { ' ' in it })
                        found.add(DeviceSource(scope,c.getString(1),"skill",style))
                }
            }
        }
        for ((row,_) in eligible) {
            if (found.size==4) break
            val terms=lookupTerms(row.text).toSet()
            val similar=terms.size>=5 && templates.any { (other,prior) ->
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
