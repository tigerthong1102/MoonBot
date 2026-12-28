package com.openmausbot.companion.storage

import android.database.sqlite.SQLiteDatabase
import android.os.CancellationSignal
import java.io.Closeable
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

internal data class PhoneTwinEntry(
    val id: Long, val text: String, val prompt: String?, val candidate: Boolean,
    val approved: Boolean, val canAnswer: Boolean, val recalled: String?, val answer: String?,
)

internal class PhoneTwinSensitiveContent : IllegalArgumentException()

internal class PhoneTwinChat(file: File, migration: CancellationSignal? = null) : Closeable {
    data class Page(val entries: List<PhoneTwinEntry>, val hasOlder: Boolean)
    private val db = SQLiteDatabase.openOrCreateDatabase(file, null)

    init {
        try {
            db.disableWriteAheadLogging()
            db.rawQuery("PRAGMA journal_mode=DELETE", null).use { check(it.moveToFirst() && it.getString(0).equals("delete", true)) }
            db.rawQuery("PRAGMA secure_delete=ON", null).use { check(it.moveToFirst() && it.getInt(0) == 1) }
            db.execSQL("CREATE TABLE IF NOT EXISTS twin_profile(slot INTEGER PRIMARY KEY CHECK(slot=1),name TEXT NOT NULL,paused INTEGER NOT NULL)")
            db.execSQL("CREATE TABLE IF NOT EXISTS import_draft(slot INTEGER PRIMARY KEY CHECK(slot=1),payload TEXT NOT NULL)")
            db.execSQL("CREATE TABLE IF NOT EXISTS import_lessons(source TEXT NOT NULL,name TEXT NOT NULL,question TEXT NOT NULL,answer TEXT NOT NULL,after_id INTEGER NOT NULL,PRIMARY KEY(source,question))")
            db.execSQL("CREATE INDEX IF NOT EXISTS import_questions ON import_lessons(question)")
            db.execSQL("CREATE TABLE IF NOT EXISTS chat(id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL, parent INTEGER, question TEXT, answer TEXT, approved INTEGER NOT NULL DEFAULT 0)")
            db.execSQL("CREATE TABLE IF NOT EXISTS draft(slot INTEGER PRIMARY KEY CHECK(slot=1),body TEXT NOT NULL,parent INTEGER)")
            db.execSQL("CREATE TRIGGER IF NOT EXISTS clear_sent_draft AFTER INSERT ON chat BEGIN DELETE FROM draft WHERE slot=1; END")
            db.execSQL("CREATE INDEX IF NOT EXISTS chat_questions ON chat(question) WHERE question IS NOT NULL")
            db.execSQL("CREATE INDEX IF NOT EXISTS chat_parent ON chat(parent) WHERE parent IS NOT NULL")
            db.execSQL("CREATE TRIGGER IF NOT EXISTS withdraw_source AFTER DELETE ON chat BEGIN UPDATE chat SET question=NULL,answer=NULL,approved=0 WHERE parent=OLD.id; END")
            indexLessonKeys(migration)
        } catch (error: Exception) { db.close(); throw error }
    }
    val memory by lazy { DeviceMemory(db, migration) }
    override fun close() = db.close()

    private fun indexLessonKeys(migration: CancellationSignal?) {
        db.beginTransaction()
        try {
            if (db.version != 0) {
                db.setTransactionSuccessful()
                return
            }
            for (table in listOf("chat","import_lessons")) {
                val indexed = db.rawQuery("PRAGMA table_info($table)", null).use { rows ->
                    var found = false
                    while (rows.moveToNext()) if (rows.getString(1) == "lesson_key") found = true
                    found
                }
                if (!indexed) db.execSQL("ALTER TABLE $table ADD COLUMN lesson_key TEXT")
                db.rawQuery("SELECT rowid,question FROM $table WHERE question IS NOT NULL", null, migration).use { rows ->
                    while (rows.moveToNext()) {
                        migration?.throwIfCanceled()
                        db.execSQL("UPDATE $table SET lesson_key=? WHERE rowid=?",
                            arrayOf<Any>(lessonKey(rows.getString(1)), rows.getLong(0)))
                    }
                }
                db.execSQL("CREATE INDEX IF NOT EXISTS ${table}_lesson_key ON $table(lesson_key) WHERE lesson_key IS NOT NULL")
            }
            db.execSQL("CREATE TRIGGER IF NOT EXISTS withdraw_lesson_key AFTER UPDATE OF question ON chat WHEN NEW.question IS NULL BEGIN UPDATE chat SET lesson_key=NULL WHERE id=NEW.id; END")
            db.version = 1
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    private fun checkChatContent(body: String, parent: Long?): String? {
        val prompt = if (parent == null) null else db.rawQuery("SELECT body FROM chat WHERE id=?", arrayOf(parent.toString())).use {
            if (it.moveToFirst()) it.getString(0) else null
        }
        if (PhoneTwinSensitive.blocks(if (prompt == null) body else prompt + "\nA: " + body)) {
            db.delete("draft", null, null)
            throw PhoneTwinSensitiveContent()
        }
        return prompt
    }

    fun send(text: String, replyingTo: Long? = null): Long {
        check(!profile().paused)
        val body = text.trim()
        val prompt = checkChatContent(body, replyingTo)
        require(body.isNotEmpty() && body.length <= 2000 && '\u0000' !in body)
        if (replyingTo != null) {
            return db.compileStatement("""
                INSERT INTO chat(body,parent,question,answer,lesson_key)
                SELECT ?,id,body,?,? FROM chat WHERE id=? AND parent IS NULL AND question IS NULL
                AND substr(body,-1) IN ('?','？','؟')
            """.trimIndent()).use {
                it.bindString(1, body)
                it.bindString(2, body)
                it.bindString(3, lessonKey(checkNotNull(prompt)))
                it.bindLong(4, replyingTo)
                it.executeInsert().also { id -> check(id != -1L) }
            }
        }
        val lesson = inlineLesson(body)
        return db.compileStatement("INSERT INTO chat(body,question,answer,lesson_key) VALUES(?,?,?,?)").use {
            it.bindString(1, body)
            if (lesson != null) {
                it.bindString(2, lesson.first)
                it.bindString(3, lesson.second)
                it.bindString(4, lessonKey(lesson.first))
            }
            it.executeInsert()
        }
    }

    data class Draft(val body: String = "", val parent: Long? = null, val prompt: String? = null)

    fun saveDraft(body: String, parent: Long?) {
        checkChatContent(body, parent)
        require(body.length <= 2000 && '\u0000' !in body)
        db.execSQL("INSERT OR REPLACE INTO draft(slot,body,parent) VALUES(1,?,?)", arrayOf<Any?>(body, parent))
    }

    fun draft(): Draft {
        val saved = db.rawQuery(
        "SELECT d.body,d.parent,c.body FROM draft d LEFT JOIN chat c ON c.id=d.parent WHERE d.slot=1", null,
    ).use {
        if (it.moveToFirst()) Draft(it.getString(0), if (it.isNull(1)) null else it.getLong(1), it.getString(2)) else Draft()
    }

        if (PhoneTwinSensitive.blocks((saved.prompt?.let { it + "\nA: " } ?: "") + saved.body)) {
            db.delete("draft", null, null)
            return Draft()
        }
        return saved
    }

    fun approve(id: Long, enabled: Boolean) {
        check(!enabled || !profile().paused)
        if (enabled) db.rawQuery("SELECT question,answer FROM chat WHERE id=?", arrayOf(id.toString())).use {
            if (it.moveToFirst() && PhoneTwinSensitive.blocks(it.getString(0).orEmpty() + "\nA: " + it.getString(1).orEmpty())) throw PhoneTwinSensitiveContent()
        }
        db.execSQL("UPDATE chat SET approved=? WHERE id=? AND question IS NOT NULL", arrayOf(if (enabled) 1 else 0, id))
    }
    fun remove(id: Long) = db.execSQL("DELETE FROM chat WHERE id=?", arrayOf(id))

    data class Profile(val name: String = "", val paused: Boolean = false)

    fun profile(): Profile = db.rawQuery("SELECT name,paused FROM twin_profile WHERE slot=1", null).use {
        if (it.moveToFirst()) Profile(it.getString(0), it.getInt(1) != 0) else Profile()
    }

    fun saveProfile(name: String, paused: Boolean) {
        if (PhoneTwinSensitive.blocks(name)) throw PhoneTwinSensitiveContent()
        require(name.length <= 100 && '\u0000' !in name)
        db.execSQL("INSERT OR REPLACE INTO twin_profile VALUES(1,?,?)", arrayOf<Any?>(name.trim(), if (paused) 1 else 0))
    }

    fun deleteTwin() {
        db.beginTransaction()
        try {
            memory
            db.delete("device_sources","scope=?",arrayOf("twin"))
            for (table in listOf("import_lessons","import_draft","chat","draft","twin_profile")) db.delete(table, null, null)
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    fun editAnswer(id: Long, answer: String) {
        val value = answer.trim()
        require(!profile().paused && value.isNotEmpty() && value.length <= 2000 && '\u0000' !in value)
        val question = db.rawQuery("SELECT question FROM chat WHERE id=?", arrayOf(id.toString())).use {
            if (it.moveToFirst()) it.getString(0).orEmpty() else ""
        }
        if (PhoneTwinSensitive.blocks(question + "\nA: " + value)) throw PhoneTwinSensitiveContent()
        db.compileStatement("UPDATE chat SET answer=?1,body=CASE WHEN parent IS NULL THEN 'Q: '||question||char(10)||'A: '||?1 ELSE ?1 END,approved=0 WHERE id=?2 AND question IS NOT NULL").use {
            it.bindString(1,value)
            it.bindLong(2,id)
            check(it.executeUpdateDelete() == 1)
        }
    }

    fun exportLessons(): String {
        val current = profile()
        check(!current.paused)
        if (PhoneTwinSensitive.blocks(current.name)) throw PhoneTwinSensitiveContent()
        val pairs = org.json.JSONArray()
        db.rawQuery("""
            SELECT question,answer FROM (SELECT question,answer,approved,lesson_key FROM chat WHERE question IS NOT NULL
            UNION ALL SELECT question,answer,1,lesson_key FROM import_lessons) WHERE lesson_key <> '' GROUP BY lesson_key HAVING COUNT(*)=1 AND MAX(approved)=1 ORDER BY question
        """.trimIndent(), null).use { rows ->
            while (rows.moveToNext()) {
                val question = rows.getString(0)
                val answer = rows.getString(1)
                if (!PhoneTwinSensitive.blocks(question + "\nA: " + answer)) pairs.put(org.json.JSONObject().put("question", question).put("answer", answer))
            }
        }
        return org.json.JSONObject().put("version",1).put("name",current.name).put("lessons",pairs).toString(2)
    }

    data class ImportDraft(val transcript: String = "", val name: String = "", val question: String = "",
        val answer: String = "", val selected: List<Pair<String, String>> = emptyList())

    fun importDraft(): ImportDraft {
        val draft = db.rawQuery("SELECT payload FROM import_draft WHERE slot=1", null).use { rows ->
        if (!rows.moveToFirst()) return@use ImportDraft()
        val record = org.json.JSONObject(rows.getString(0))
        val pairs = record.getJSONArray("selected")
        ImportDraft(record.getString("transcript"), record.getString("name"), record.getString("question"),
            record.getString("answer"), List(pairs.length()) { i ->
                val pair = pairs.getJSONArray(i)
                pair.getString(0) to pair.getString(1)
            })
    }

        if (blockedImport(draft)) {
            saveImportDraft(ImportDraft())
            return ImportDraft()
        }
        return draft
    }

    private fun blockedImport(draft: ImportDraft): Boolean =
         listOf(draft.name, draft.transcript, draft.question + "\nA: " + draft.answer).any(PhoneTwinSensitive::blocks)
            || draft.selected.any { (q,a) -> PhoneTwinSensitive.blocks(q + "\nA: " + a) }

    fun saveImportDraft(draft: ImportDraft) {
        val blocked = blockedImport(draft)
        if (blocked || draft.transcript.isEmpty()) {
            db.execSQL("DELETE FROM import_draft")
            if (blocked) throw PhoneTwinSensitiveContent()
            return
        }
        require(draft.transcript.toByteArray().size <= 65536 && draft.selected.size <= 128)
        val pairs = org.json.JSONArray()
        draft.selected.forEach { pairs.put(org.json.JSONArray().put(it.first).put(it.second)) }
        val record = org.json.JSONObject().put("transcript",draft.transcript).put("name",draft.name)
            .put("question",draft.question).put("answer",draft.answer).put("selected",pairs)
        db.execSQL("INSERT OR REPLACE INTO import_draft VALUES(1,?)", arrayOf(record.toString()))
    }

    fun importLessons(name: String, pairs: List<Pair<String, String>>) {
        require(!profile().paused && name.isNotBlank() && name.length <= 200 && '\u0000' !in name && pairs.size in 1..128)
        if (PhoneTwinSensitive.blocks(name) || pairs.any { (q,a) -> PhoneTwinSensitive.blocks(q + "\nA: " + a) }) {
            db.execSQL("DELETE FROM import_draft")
            throw PhoneTwinSensitiveContent()
        }
        val source = java.util.UUID.randomUUID().toString()
        db.beginTransaction()
        try {
            for ((question, answer) in pairs) {
                require(listOf(question, answer).all { it.isNotBlank() && it.length <= 2000 && '\u0000' !in it })
                db.execSQL("INSERT INTO import_lessons(source,name,question,answer,after_id,lesson_key) SELECT ?,?,?,?,COALESCE(MAX(id),0),? FROM chat", arrayOf(source, name, question, answer, lessonKey(question)))
            }
            db.execSQL("DELETE FROM import_draft")
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    fun importedSources(): List<Pair<String, String>> =
        db.rawQuery("SELECT source,name FROM import_lessons GROUP BY source ORDER BY MAX(rowid) DESC", null).use { rows ->
            buildList { while (rows.moveToNext()) add(rows.getString(0) to rows.getString(1)) }
        }

    fun importedExcerpts(source: String): List<Pair<String, String>> =
        db.rawQuery("SELECT question,answer FROM import_lessons WHERE source=? ORDER BY rowid", arrayOf(source)).use { rows ->
            buildList {
                while (rows.moveToNext()) {
                    val question = rows.getString(0)
                    val answer = rows.getString(1)
                    if (!PhoneTwinSensitive.blocks(question + "\nA: " + answer)) add(question to answer)
                }
            }
        }

    fun withdrawImport(source: String) = db.execSQL("DELETE FROM import_lessons WHERE source=?", arrayOf(source))

    fun approvedAnswer(question: String): String? =
        if (profile().paused || question.length > 1000 || PhoneTwinSensitive.blocks(question)) null else recall(question,Long.MAX_VALUE)

    private fun recall(question: String, before: Long): String? {
        val key = lessonKey(question)
        if (key.isEmpty()) return null
        return db.rawQuery("SELECT id,answer,approved FROM chat WHERE lesson_key=?1 UNION ALL SELECT after_id,answer,1 FROM import_lessons WHERE lesson_key=?1 LIMIT 2", arrayOf(key)).use {
            if (!it.moveToFirst() || it.getLong(0) >= before || it.getInt(2) != 1) return null
            val answer = it.getString(1)
            if (PhoneTwinSensitive.blocks(question + "\nA: " + answer) || it.moveToNext()) null else answer
        }

    }

    fun page(before: Long? = null): Page {
        val entries = mutableListOf<PhoneTwinEntry>()
        val canRecall = !profile().paused
        db.rawQuery("""
            SELECT m.id,m.body,m.parent,p.body,m.question IS NOT NULL,m.approved,m.answer
            FROM chat m LEFT JOIN chat p ON p.id=m.parent WHERE m.id < ? ORDER BY m.id DESC LIMIT ?
        """.trimIndent(), arrayOf((before ?: Long.MAX_VALUE).toString(), (PAGE_SIZE + 1).toString())).use {
            while (it.moveToNext()) {
                if (entries.size == PAGE_SIZE) return Page(entries.asReversed(), true)
                val id = it.getLong(0)
                val body = it.getString(1)
                val prompt = it.getString(3)
                if (PhoneTwinSensitive.blocks((prompt?.let { question -> question + "\nA: " } ?: "") + body)) {
                    entries += PhoneTwinEntry(id, "••••", null, false, false, false, null, null)
                    continue
                }
                val candidate = it.getInt(4) != 0
                val root = it.isNull(2)
                entries += PhoneTwinEntry(id, body, prompt, candidate, it.getInt(5) != 0,
                    root && !candidate && (body.endsWith("?") || body.endsWith("？") || body.endsWith("؟")),
                    if (canRecall && root && !candidate) recall(body, id) else null, it.getString(6))
            }
        }
        return Page(entries.asReversed(), false)
    }

    companion object {
        const val PAGE_SIZE = 30

        suspend fun open(file: () -> File): PhoneTwinChat {
            var pending: PhoneTwinChat? = null
            try {
                withContext(Dispatchers.IO) {
                    suspendCancellableCoroutine<Unit> { task ->
                        val signal = CancellationSignal()
                        task.invokeOnCancellation { signal.cancel() }
                        task.resumeWith(runCatching {
                            signal.throwIfCanceled()
                            val store = PhoneTwinChat(file(), signal)
                            pending = store
                            store.memory
                            Unit
                        })
                    }
                }
                return checkNotNull(pending).also { pending = null }
            } finally {
                pending?.close()
            }
        }

        private val spaces = Regex("[\\s\\p{Z}]+")
        fun lessonKey(question: String): String = java.text.Normalizer.normalize(question, java.text.Normalizer.Form.NFC)
            .lowercase().trim().trimEnd { it in "?.!？。！؟" }.trimEnd().replace(spaces, " ")
        private fun inlineLesson(body: String): Pair<String, String>? {
            val lines = body.split('\n')
            if (lines.size != 2) return null
            for ((q, a) in listOf("Q:" to "A:", "Hỏi:" to "Đáp:")) {
                if (!lines[0].startsWith(q) || !lines[1].startsWith(a)) continue
                val question = lines[0].drop(q.length).trim()
                val answer = lines[1].drop(a.length).trim()
                if (question.isNotEmpty() && answer.isNotEmpty()) return question to answer
            }
            return null
        }
    }
}
