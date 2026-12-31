package com.openmausbot.companion.ui

import android.content.Intent
import com.openmausbot.companion.BuildConfig
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AiPlansButtonTest {
    private val origin = "https://test-billing.startupbot.ai"

    @Test
    fun onlyDirectApksCanContainTheBillingOrigin() {
        if (BuildConfig.BUILD_TYPE == "direct") {
            assertNotNull(aiPlansIntent(BuildConfig.BUILD_TYPE, BuildConfig.AI_BILLING_ORIGIN, "vi"))
        } else {
            assertEquals("", BuildConfig.AI_BILLING_ORIGIN)
        }
        for (type in listOf("release", "debug", "preview", "play", "")) {
            assertNull(aiPlansIntent(type, origin, "vi"))
        }
    }

    @Test
    fun opensOnlyThePublicPlansPageWithoutAccountOrSessionData() {
        for (language in listOf("vi", "en", "fr", "vi&email=test", "")) {
            val intent = assertNotNull(aiPlansIntent("direct", origin, language))
            val expected = if (language == "vi") "vi" else "en"
            assertEquals(Intent.ACTION_VIEW, intent.action)
            assertEquals(setOf(Intent.CATEGORY_BROWSABLE), intent.categories)
            assertEquals("$origin/?lang=$expected#plans", intent.dataString)
            assertNull(intent.extras)
            assertNull(intent.clipData)
        }
    }

    @Test
    fun billingIsAlsoDirectOnlyAndNeverAcceptsAnUntrustedDestination() {
        val section = AiAccountSection.Billing
        assertNull(aiPlansIntent("direct", "$origin?redirect=example.org", "vi", section))
        assertNull(aiPlansIntent("release", origin, "vi", section))
        val intent = assertNotNull(aiPlansIntent("direct", origin, "vi&email=test", section))
        assertEquals("$origin/?lang=en#billing", intent.dataString)
        assertNull(intent.extras)
    }

    @Test
    fun topUpUsesTheDirectOnlyBillingPageWithNoPrivateInformation() {
        val section = AiAccountSection.Credits
        val portal = "https://billing.startupbot.ai"
        for (type in listOf("play", "release", "debug")) assertNull(aiPlansIntent(type, portal, "vi", section))
        assertNull(aiPlansIntent("direct", "$portal?account=private", "vi", section))
        for ((locale, language) in listOf("en" to "en", "vi" to "vi", "vi&account=private" to "en")) {
            for (target in AiAccountSection.entries) {
                val intent = assertNotNull(aiPlansIntent("direct", portal, locale, target))
                assertEquals("https://app.startupbot.ai/billing?lang=$language#${target.anchor}", intent.dataString)
                val app = assertNotNull(aiPlansIntent("direct", "https://app.startupbot.ai", locale, target))
                assertEquals(intent.dataString, app.dataString)
                assertEquals(Intent.ACTION_VIEW, intent.action)
                assertNull(intent.extras)
                assertNull(intent.clipData)
            }
        }
    }

    @Test
    fun onlyOneAsciiDnsLabelMayPrecedeStartupBot() {
        for (label in listOf("a", "0", "a-b", "x".repeat(63))) {
            assertNotNull(aiPlansIntent("direct", "https://$label.startupbot.ai", "vi"))
        }
        for (value in listOf(
            "", "https://startupbot.ai", "http://test.startupbot.ai", "https://a.b.startupbot.ai",
            "https://a.startupbot.ai.evil", "https://a.startupbot.ai@evil", "https://u@a.startupbot.ai",
            "https://-a.startupbot.ai", "https://a-.startupbot.ai", "https://x_y.startupbot.ai",
            "https://xn--abc.startupbot.ai", "https://tên.startupbot.ai", "https://${"x".repeat(64)}.startupbot.ai",
            "$origin:443", "$origin/", "$origin#plans", "$origin?email=test", "$origin\n", " $origin",
        )) assertNull(aiPlansIntent("direct", value, "en"), value)
    }
}
