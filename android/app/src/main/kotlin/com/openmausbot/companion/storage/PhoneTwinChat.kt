package com.openmausbot.companion.storage

import android.database.sqlite.SQLiteDatabase
import java.io.Closeable
import java.io.File

internal data class PhoneTwinEntry(
    val id: Long, val text: String, val prompt: String?, val candidate: Boolean,
    val approved: Boolean, val canAnswer: Boolean, val recalled: String?,
)

internal class PhoneTwinSensitiveContent : IllegalArgumentException()

internal class PhoneTwinChat(file: File) : Closeable {
    data class Page(val entries: List<PhoneTwinEntry>, val hasOlder: Boolean)
    private val db = SQLiteDatabase.openOrCreateDatabase(file, null)

    init {
        try {
            db.disableWriteAheadLogging()
            db.rawQuery("PRAGMA journal_mode=DELETE", null).use { check(it.moveToFirst() && it.getString(0).equals("delete", true)) }
            db.rawQuery("PRAGMA secure_delete=ON", null).use { check(it.moveToFirst() && it.getInt(0) == 1) }
            db.execSQL("CREATE TABLE IF NOT EXISTS chat(id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL, parent INTEGER, question TEXT, answer TEXT, approved INTEGER NOT NULL DEFAULT 0)")
            db.execSQL("CREATE TABLE IF NOT EXISTS draft(slot INTEGER PRIMARY KEY CHECK(slot=1),body TEXT NOT NULL,parent INTEGER)")
            db.execSQL("CREATE TRIGGER IF NOT EXISTS clear_sent_draft AFTER INSERT ON chat BEGIN DELETE FROM draft WHERE slot=1; END")
            db.execSQL("CREATE INDEX IF NOT EXISTS chat_questions ON chat(question) WHERE question IS NOT NULL")
            db.execSQL("CREATE INDEX IF NOT EXISTS chat_parent ON chat(parent) WHERE parent IS NOT NULL")
            db.execSQL("CREATE TRIGGER IF NOT EXISTS withdraw_source AFTER DELETE ON chat BEGIN UPDATE chat SET question=NULL,answer=NULL,approved=0 WHERE parent=OLD.id; END")
        } catch (error: Exception) { db.close(); throw error }
    }
    override fun close() = db.close()

    private fun checkChatContent(body: String, parent: Long?) {
        val content = if (parent == null) body else db.rawQuery("SELECT body FROM chat WHERE id=?", arrayOf(parent.toString())).use {
            if (it.moveToFirst()) it.getString(0) + "\nA: " + body else body
        }
        if (PhoneTwinSensitive.blocks(content)) {
            db.delete("draft", null, null)
            throw PhoneTwinSensitiveContent()
        }
    }

    fun send(text: String, replyingTo: Long? = null): Long {
        val body = text.trim()
        checkChatContent(body, replyingTo)
        require(body.isNotEmpty() && body.length <= 2000 && '\u0000' !in body)
        if (replyingTo != null) {
            return db.compileStatement("""
                INSERT INTO chat(body,parent,question,answer)
                SELECT ?,id,body,? FROM chat WHERE id=? AND parent IS NULL AND question IS NULL
                AND substr(body,-1) IN ('?','？')
            """.trimIndent()).use {
                it.bindString(1, body)
                it.bindString(2, body)
                it.bindLong(3, replyingTo)
                it.executeInsert().also { id -> check(id != -1L) }
            }
        }
        val lesson = inlineLesson(body)
        return db.compileStatement("INSERT INTO chat(body,question,answer) VALUES(?,?,?)").use {
            it.bindString(1, body)
            if (lesson != null) {
                it.bindString(2, lesson.first)
                it.bindString(3, lesson.second)
            }
            it.executeInsert()
        }
    }

    data class Draft(val body: String = "", val parent: Long? = null, val prompt: String? = null)

    fun saveDraft(body: String, parent: Long?) {
        checkChatContent(body, parent)
        require(body.length <= 2000 && '\u0000' !in body)
        db.execSQL("INSERT OR REPLACE INTO draft(slot,body,parent) VALUES(1,?,?)", arrayOf(body, parent))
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
        if (enabled) db.rawQuery("SELECT question,answer FROM chat WHERE id=?", arrayOf(id.toString())).use {
            if (it.moveToFirst() && PhoneTwinSensitive.blocks(it.getString(0).orEmpty() + "\nA: " + it.getString(1).orEmpty())) throw PhoneTwinSensitiveContent()
        }
        db.execSQL("UPDATE chat SET approved=? WHERE id=? AND question IS NOT NULL", arrayOf(if (enabled) 1 else 0, id))
    }
    fun remove(id: Long) = db.execSQL("DELETE FROM chat WHERE id=?", arrayOf(id))

    private fun recall(question: String, before: Long): String? =
        db.rawQuery("SELECT id,answer,approved FROM chat WHERE question=? LIMIT 2", arrayOf(question)).use {
            if (!it.moveToFirst() || it.getLong(0) >= before || it.getInt(2) != 1) return null
            val answer = it.getString(1)
            if (PhoneTwinSensitive.blocks(question + "\nA: " + answer) || it.moveToNext()) null else answer
        }

    fun page(before: Long? = null): Page {
        val entries = mutableListOf<PhoneTwinEntry>()
        db.rawQuery("""
            SELECT m.id,m.body,m.parent,p.body,m.question IS NOT NULL,m.approved
            FROM chat m LEFT JOIN chat p ON p.id=m.parent WHERE m.id < ? ORDER BY m.id DESC LIMIT ?
        """.trimIndent(), arrayOf((before ?: Long.MAX_VALUE).toString(), (PAGE_SIZE + 1).toString())).use {
            while (it.moveToNext()) {
                if (entries.size == PAGE_SIZE) return Page(entries.asReversed(), true)
                val id = it.getLong(0)
                val body = it.getString(1)
                val candidate = it.getInt(4) != 0
                val root = it.isNull(2)
                entries += PhoneTwinEntry(id, body, it.getString(3), candidate, it.getInt(5) != 0,
                    root && !candidate && (body.endsWith("?") || body.endsWith("？")),
                    if (root && !candidate) recall(body, id) else null)
            }
        }
        return Page(entries.asReversed(), false)
    }

    companion object {
        const val PAGE_SIZE = 30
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
