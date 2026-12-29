package com.openmausbot.companion.ui

import java.util.Locale
import com.openmausbot.companion.core.AgentBatchCommand
import com.openmausbot.companion.core.AccountAgentCapabilities
import com.openmausbot.companion.core.AccountAgentWorkspace
import com.openmausbot.companion.core.AccountWorkspaceScope
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.PhoneTwinOwner
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AnimalDictionaryTest {
    @Test
    fun batchConfirmationRechecksAuthorityAfterEveryGreetingAndRetriesOnlyWithTheOriginalId() = runBlocking {
        val prefs = RuntimeEnvironment.getApplication().getSharedPreferences("fixture-batch-greeting", 0)
        val issuer = "https://mobile.example.invalid"
        val connection = requireNotNull(Connection.parse(issuer)).copy(
            id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:$issuer")
        val scope = AccountWorkspaceScope(connection.id, requireNotNull(PhoneTwinOwner.from(connection)), 1, 2)
        val first = AccountAgentWorkspace(scope, "alice", 4, AccountAgentCapabilities(1, emptyList(), true), emptyList())
        val next = first.copy(scope = scope.copy(liveEpoch = 3))
        val command = AgentBatchCommand(100, "animal-dog")
        val confirmation = AgentBatchConfirmation()
        val reads = mutableListOf<Long>()
        var current = true
        var dismissed = false
        suspend fun discover(owner: AccountWorkspaceScope, response: AccountAgentWorkspace, permitted: Boolean = true) =
            confirmation.load(owner, { current }, { reads += it.liveEpoch; response }, { permitted }, { dismissed = true })
        val approved = requireNotNull(discover(scope, first))
        val id = AgentBatchRequests.reserve(prefs, approved, command)
        assertNull(discover(next.scope, first))
        assertNull(discover(next.scope, next, permitted = false))
        val renewed = requireNotNull(discover(next.scope, next))
        assertEquals(listOf(2L, 3L, 3L, 3L), reads)
        assertEquals(next.scope, renewed.scope)
        assertEquals(id, AgentBatchRequests.reserve(prefs, renewed, command))
        assertNull(confirmation.load(next.scope, { current }, { current = false; next }, { true }, { dismissed = true }))
        assertFalse(dismissed)
        current = true
        assertNull(discover(next.scope, next.copy(historyGeneration = 5)))
        assertTrue(dismissed)
        dismissed = false
        assertNull(discover(next.scope, next.copy(account = "other")))
        assertTrue(dismissed)
        assertEquals(id, AgentBatchRequests.reserve(prefs, next, command))
    }

    @Test
    fun batchRetryIdentitySurvivesReopeningButCannotCrossAccountGenerationOrMascot() {
        val saved = RuntimeEnvironment.getApplication().getSharedPreferences("fixture-agent-batches", 0)
        val issuer = "https://mobile.example.invalid"
        val connection = requireNotNull(Connection.parse(issuer)).copy(
            id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:$issuer")
        val scope = AccountWorkspaceScope(connection.id, requireNotNull(PhoneTwinOwner.from(connection)), 1, 2)
        val workspace = AccountAgentWorkspace(scope, "test", 4, AccountAgentCapabilities(1, emptyList(), true), emptyList())
        val command = AgentBatchCommand(100, "animal-dog")
        val id = AgentBatchRequests.reserve(saved, workspace, command)
        val reopened = workspace.copy(scope = scope.copy(clientEpoch = 3, liveEpoch = 4))
        assertEquals(id, AgentBatchRequests.reserve(saved, reopened, command))
        assertTrue(id != AgentBatchRequests.reserve(saved, workspace.copy(account = "other"), command))
        assertTrue(id != AgentBatchRequests.reserve(saved, workspace.copy(historyGeneration = 5), command))
        assertTrue(id != AgentBatchRequests.reserve(saved, workspace, command.copy(mascotBody = null)))
        AgentBatchRequests.acknowledge(saved, reopened, command, id)
        val next = AgentBatchRequests.reserve(saved, workspace, command)
        assertTrue(id != next)
        AgentBatchRequests.acknowledge(saved, reopened, command, id)
        assertEquals(next, AgentBatchRequests.reserve(saved, workspace, command))
    }

    @Test
    fun chiefBatchRequiresWholeDirectInstructionAndExactAnimal() {
        val dictionary = AnimalDictionary(RuntimeEnvironment.getApplication())
        fun command(text: String) = AgentBatchCommand.parse(text, dictionary::exactCommandIcon)
        for (text in listOf("tạo cho tôi 100 AI Agent /bot với icon chó hết", "tạo 100 bot hình chó",
            " \uFEFF tạo 100 bot hình chó\uFEFF ",
            "Create 100 AI agents with dog icons", "Ken, hãy tạo cho mình 100 bot với hình cún!",
            "Ken: please create for me 100 bots all with a puppy avatar.",
            "Ken, hãy tạo cho mình 100 AI agents/bots với biểu tượng con chó tất cả!", "tao 100 bot hinh cho")) {
            assertTrue(AgentBatchCommand.attempted(text))
            assertEquals(AgentBatchCommand(100, "animal-dog"), command(text), text)
        }
        assertEquals(AgentBatchCommand(100, null), command("create 100 bots"))
        assertEquals(AgentBatchCommand(2, "animal-cat"), command("Create 2 bots with cat avatars."))
        assertEquals(AgentBatchCommand(5, "animal-panda"), command("tạo 5 bot hình gấu trúc"))
        for (text in listOf("Create 101 bots", "Create 0 bots", "create 1 bot", "create 2.5 bots",
            "\uFEFFcreate 101 bots",
            "create 100 bots?", "tạo 5 bot icon chó và mèo", "create 4 bots with do icons",
            "Create 100 bots\nThen rename them", "create 20 bots with no icons")) {
            assertTrue(AgentBatchCommand.attempted(text), text)
            assertNull(command(text), text)
        }
        for (text in listOf("“Create 100 bots”", "Translate: Create 100 bots", "Can you create 3 bots?",
            "Đừng tạo 100 bot", "Tạo 100 báo cáo", "create a document")) {
            assertFalse(AgentBatchCommand.attempted(text), text)
            assertNull(command(text), text)
        }
    }

    @Test
    fun namesMatchExactlyThreeLooksInEveryLanguage() {
        val app = RuntimeEnvironment.getApplication()
        val dictionary = AnimalDictionary(app)
        val aliases = app.assets.open("words.json").bufferedReader().use { JSONObject(it.readText()).getJSONObject("aliases") }
        val animals = dictionary.icons.values.distinctBy { it.key }
        assertEquals(69, dictionary.languages.size)
        assertEquals(100, animals.size)
        assertEquals(300, dictionary.icons.size)
        for (tag in dictionary.languages) {
            val lang = dictionary.language(Locale.forLanguageTag(tag))
            assertEquals(tag, lang)
            for (field in listOf("title", "search", "clear", "close", "random", "empty")) {
                assertTrue(dictionary.text(lang, field).isNotBlank())
            }
            for (icon in animals) {
                val name = dictionary.name(icon, lang)
                assertTrue(name.isNotBlank())
                val results = dictionary.matches(name, lang)
                assertEquals(listOf(icon.id, "${icon.id}-2", "${icon.id}-3"), results.map { it.id }, "$lang $name")
                assertEquals(3, results.map { it.file to it.hue }.distinct().size)
                aliases.getJSONObject(lang).optJSONArray(icon.key)?.let { list ->
                    for (i in 0 until list.length()) {
                        val query = list.getString(i)
                        assertEquals(results, dictionary.matches(query, lang), "$lang $query")
                    }
                }
            }
        }
        for ((tag, query) in mapOf("vi-VN" to " RAN ", "zh-Hant" to "蛇", "ja-JP" to "へび", "de" to "Schlange", "tr" to "YILAN")) {
            val lang = dictionary.language(Locale.forLanguageTag(tag))
            assertEquals(listOf("animal-snake", "animal-snake-2", "animal-snake-3"), dictionary.matches(query, lang).map { it.id })
        }
        assertEquals("zh-tw", dictionary.language(Locale.forLanguageTag("zh-HK")))
        assertEquals("pt-br", dictionary.language(Locale.forLanguageTag("pt-BR")))
        assertEquals("en", dictionary.language(Locale.ROOT))
        assertTrue(dictionary.matches("no-such-query", "en").isEmpty())
    }
}
