package com.openmausbot.companion.storage

import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.SQLiteMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@SQLiteMode(SQLiteMode.Mode.NATIVE)
class PhoneTwinChatTest {
    @Test fun sensitiveContentIsRejectedBeforeSavingAndClearsPartialDraft() {
        val file = File(temp.root, "safe.sqlite")
        PhoneTwinChat(file).use { chat ->
            val samples = listOf("""{"password":"abc","other":"keep"}""", "ＡＰＩ＿ＫＥＹ： abcdef", "Mật khẩu là private", "Bear" + "er fixture-12345678",
                "Basic ZGVtbzpwYXNz", "Authorization: Basic YTpi", "OTP ４２１３６９", "4111 1111 1111 1111", "sk-" + "fixture123456", "１２３４５６", "to\u200Bken=test")
            for (value in samples) {
                chat.saveDraft("superseded-local-twin-draft", null)
                assertFails { chat.saveDraft(value, null) }
                assertEquals("", chat.draft().body)
                assertFails { chat.send(value) }
            }
            assertTrue(chat.page().entries.isEmpty())
            assertFalse(file.readBytes().toString(Charsets.ISO_8859_1).contains("superseded-local-twin-draft"))
            assertFalse(File(file.path + "-wal").exists())
            assertFalse(File(file.path + "-journal").exists())
            val q = chat.send("What is the password?")
            assertFails { chat.send("example", q) }
            assertFails { chat.saveDraft("example", q) }
            chat.send("How do I change a password safely?")
            val reference = "Reference 41111111-1111-4111-8111-111111111111"
            assertFails { chat.send(reference + " card 4111 1111 1111 1111") }
            for (policy in listOf(reference, "What are the basic rules?", "We teach basic mathematics.", "Your password is case-sensitive.", "The API key is generated in Settings.")) {
                chat.saveDraft(policy, null)
                chat.send(policy)
                assertFails { chat.send(policy + "\nToken=fixture") }
            }
            chat.send("4432 1098 7654 3210")
        }
    }

    @get:Rule val temp = TemporaryFolder()

    @Test fun approvalAmbiguityAndWithdrawalSurviveRestart() {
        val file = File(temp.root, "chat.sqlite")
        val source = PhoneTwinChat(file).use { chat ->
            val id = chat.send("Hỏi: Ở đâu?\nĐáp: Hà Nội")
            chat.send("Ở đâu?")
            assertNull(chat.page().entries.last().recalled)
            chat.approve(id, true)
            id
        }
        PhoneTwinChat(file).use { chat ->
            assertEquals("Hà Nội", chat.page().entries.last().recalled)
            val conflict = chat.send("Q: Ở đâu?\nA: Khác")
            assertNull(chat.page().entries.first { it.text == "Ở đâu?" }.recalled)
            chat.remove(conflict)
            chat.approve(source, false)
            assertNull(chat.page().entries.last().recalled)
            chat.approve(source, true)
            chat.remove(source)
            assertNull(chat.page().entries.last().recalled)
        }
    }

    @Test fun replySourceControlsRecallAndDeletion() {
        PhoneTwinChat(File(temp.root, "chat.sqlite")).use { chat ->
            assertFails { chat.send("Here", 999) }
            val text = "Dòng một\nDòng hai？"
            val question = chat.send(text)
            val answer = chat.send("Ở đây", question)
            assertFails { chat.send("Not a question", answer) }
            chat.send(text)
            chat.approve(answer, true)
            assertEquals("Ở đây", chat.page().entries.last().recalled)
            chat.remove(question)
            val page = chat.page()
            assertEquals(2, page.entries.size)
            assertFalse(page.entries.first().candidate)
            assertNull(page.entries.last().recalled)
        }
    }

    @Test fun draftSurvivesUnlockAndCannotAttachToDeletedQuestion() {
        val file = File(temp.root, "chat.sqlite")
        PhoneTwinChat(file).use { chat ->
            val id = chat.send("Where?")
            chat.saveDraft("Still typing", id)
            assertEquals("Where?", chat.draft().prompt)
            chat.remove(id)
        }
        PhoneTwinChat(file).use { chat ->
            val saved = chat.draft()
            assertEquals("Still typing", saved.body)
            assertNull(saved.prompt)
            assertFails { chat.send(saved.body, saved.parent) }
            assertEquals(saved.body, chat.draft().body)
            chat.send(saved.body)
            assertEquals("", chat.draft().body)
        }
    }

    @Test fun boundedPagesRetainOldEvidence() {
        PhoneTwinChat(File(temp.root, "chat.sqlite")).use { chat ->
            assertFails { chat.send("a".repeat(2001)) }
            chat.approve(chat.send("Q: Project?\nA: One"), true)
            repeat(1200) { chat.send("Message $it") }
            chat.send("Project?")
            var page = chat.page()
            assertEquals("One", page.entries.last().recalled)
            val ids = mutableSetOf<Long>()
            while (true) {
                assertTrue(page.entries.size <= PhoneTwinChat.PAGE_SIZE)
                page.entries.forEach { assertTrue(ids.add(it.id)) }
                if (!page.hasOlder) break
                page = chat.page(page.entries.first().id)
            }
            assertEquals(1202, ids.size)
        }
    }
}
