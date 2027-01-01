package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json

class ProviderRecipientsTest {
    private fun engine(driver: String) = Instance("fixture", driver, "Misleading display name",
        ProviderSnapshot("available", authenticated = true), ModelCatalog("fixture", listOf(ModelOption("fixture", "Fixture"))))
    private val route = "fixture" to "fixture"

    @Test
    fun pairedRoutesRequireAnAvailableOfficialModelOnThisExactInstance() {
        val options = Json.decodeFromString<List<ModelOption>>("""[
            {"id":"grok-4.7","label":"Official"},
            {"id":"my-proxy","label":"Official","custom":true},
            {"id":"ollama::local-chat","label":"Local"},
            {"id":"some-service::gpt","label":"Routed"},
            {"id":"rapid_mlx-tiny","label":"Injected"},
            {"id":"omlx-chat","label":"Hosted"},
            {"id":"blocked","label":"Blocked","orgBlocked":true},
            {"id":"duplicate","label":"Cloud"},
            {"id":"duplicate","label":"Shadow","custom":true}
        ]""")
        val source = engine("grokAgent").copy(models = ModelCatalog("my-proxy", options))
        val labels = listOf(source).confirmedRecipients()
        assertEquals(mapOf(("fixture" to "grok-4.7") to "Grok"), labels)
        assertTrue(listOf(source.copy(snapshot = source.snapshot.copy(freeFallback = true))).confirmedRecipients().isEmpty())
        assertTrue(listOf(source.copy(models = ModelCatalog("grok-4.7", emptyList()))).confirmedRecipients().isEmpty())
    }

    @Test
    fun onlyConfirmedDriversAndEndpointsSupplyNames() {
        for ((driver, label) in mapOf("claudeAgent" to "Claude", "antigravityAgent" to "Gemini",
                "deepseekAgent" to "DeepSeek", "grokAgent" to "Grok", "kimiAgent" to "Kimi", "codex" to "OpenAI")) {
            val source = engine(driver)
            assertEquals(label, listOf(source).confirmedRecipients()[route])
            assertTrue(listOf(source.copy(url = "https://unknown.example.invalid")).confirmedRecipients().isEmpty())
            assertTrue(listOf(source.copy(access = "custom")).confirmedRecipients().isEmpty())
            assertTrue(listOf(source.copy(modelsUnconfirmed = true)).confirmedRecipients().isEmpty())
            assertTrue(listOf(source.copy(readOnly = true)).confirmedRecipients().isEmpty())
            val denied = Json.parseToJsonElement("""{"deny":["fixture"]}""")
            assertTrue(listOf(source.copy(policy = denied)).confirmedRecipients().isEmpty())
            assertTrue(listOf(source.copy(snapshot = source.snapshot.copy(unverified = true))).confirmedRecipients().isEmpty())
        }
        val codex = engine("codex")
        assertTrue(listOf(codex.copy(snapshot = codex.snapshot.copy(billing = "subscription"))).confirmedRecipients().isEmpty())
        val plan = codex.copy(snapshot = codex.snapshot.copy(chatgptPlan = true))
        assertEquals("ChatGPT", listOf(plan).confirmedRecipients()[route])
        assertTrue(listOf(plan.copy(snapshot = plan.snapshot.copy(authenticated = null))).confirmedRecipients().isEmpty())
        assertTrue(listOf(plan, codex).confirmedRecipients().isEmpty())
        val custom = engine("openai-compat")
        assertTrue(listOf(custom).confirmedRecipients().isEmpty())
        assertEquals("OpenRouter", listOf(custom.copy(url = "https://openrouter.ai/api/v1/")).confirmedRecipients()[route])
        assertTrue(listOf(custom.copy(url = "https://openrouter.ai.invalid/api/v1/")).confirmedRecipients().isEmpty())
    }
}
