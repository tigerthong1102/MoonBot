package com.openmausbot.companion.ui

import android.content.ComponentName
import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import com.openmausbot.companion.BuildConfig
import com.openmausbot.companion.R
import com.openmausbot.companion.core.BillingTarget
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.StreamFrame
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.*
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AiPlansButtonTest {
    init {
        val app = RuntimeEnvironment.getApplication()
        shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
    }

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val origin = "https://test-billing.startupbot.ai"
    private val code = "a03f".repeat(16)

    @Test
    fun onlyDirectApksCanContainTheBillingOrigin() {
        if (BuildConfig.BUILD_TYPE == "direct") {
            assertTrue(directBilling(BuildConfig.BUILD_TYPE, BuildConfig.AI_BILLING_ORIGIN))
        } else {
            assertEquals("", BuildConfig.AI_BILLING_ORIGIN)
        }
        for (type in listOf("release", "debug", "preview", "play", "")) {
            assertFalse(directBilling(type, origin))
        }
    }

    @Test
    fun handoffPinsTheBrowserDestinationAndNeverAcceptsArbitraryCredentials() {
        val intent = assertNotNull(billingIntent(code))
        assertEquals(Intent.ACTION_VIEW, intent.action)
        assertEquals(setOf(Intent.CATEGORY_BROWSABLE), intent.categories)
        assertEquals("https://app.startupbot.ai/billing/handoff#$code", intent.dataString)
        assertNull(intent.extras)
        assertNull(intent.data?.query)
        assertNull(intent.clipData)
        for (bad in listOf("sb_mobile_test", code.uppercase(), "$code\n", code.dropLast(1), "$code?next=example", "")) {
            assertNull(billingIntent(bad))
        }
    }

    @Test
    fun onlyOneAsciiDnsLabelMayPrecedeStartupBot() {
        for (label in listOf("a", "0", "a-b", "x".repeat(63))) {
            assertTrue(directBilling("direct", "https://$label.startupbot.ai"))
        }
        for (value in listOf(
            "", "https://startupbot.ai", "http://test.startupbot.ai", "https://a.b.startupbot.ai",
            "https://a.startupbot.ai.evil", "https://a.startupbot.ai@evil", "https://u@a.startupbot.ai",
            "https://-a.startupbot.ai", "https://a-.startupbot.ai", "https://x_y.startupbot.ai",
            "https://xn--abc.startupbot.ai", "https://tên.startupbot.ai", "https://${"x".repeat(64)}.startupbot.ai",
            "$origin:443", "$origin/", "$origin#plans", "$origin?email=test", "$origin\n", " $origin",
        )) assertFalse(directBilling("direct", value), value)
    }

    @Test
    @Config(qualifiers = "en-w320dp-h568dp-night")
    fun directAccountCanCompareSixPlansBeforeChoosingAnUpgradeOnSmallScreens() {
        assertEquals(listOf("starter", "plus", "pro", "super", "max", "ultra"), BillingTarget.plans.map { it.id })
        assertEquals(listOf(10, 20, 50, 100, 200, 500), BillingTarget.plans.map { it.monthlyUsd })
        val ends = System.currentTimeMillis() + 600000
        withPlanSheet("""{"ready":true,"plan":"plus","ends":$ends,"remaining":20,"chatScope":"$code","autoRenew":true,"models":["example/small"]}""") { handoffs ->
            val activity = compose.activity
            compose.waitUntil(10_000) {
                compose.onAllNodesWithText("Current plan · Startup AI Plus").fetchSemanticsNodes().isNotEmpty()
            }
            compose.onNodeWithText("Manage plan").assertIsEnabled()
            compose.onNodeWithText("Buy Startup AI Credit").assertIsEnabled()
            compose.onNodeWithText("Upgrade to Plus").assertDoesNotExist()
            compose.onNodeWithText("View invoices").assertIsEnabled()
            compose.onNodeWithText("Downgrade to Starter").assertIsEnabled()
            for (price in listOf(10, 20, 50, 100, 200, 500)) {
                compose.onNodeWithText("$$price / month").performScrollTo().assertIsDisplayed()
            }
            assertTrue(handoffs.isEmpty())
            assertNull(shadowOf(activity).nextStartedActivity)
            compose.onNodeWithText("Upgrade to Max").performScrollTo().assertIsEnabled().performClick()
            compose.waitUntil(10_000) { compose.runOnIdle { shadowOf(activity).peekNextStartedActivity() != null } }
            assertEquals(listOf("""{"target":"max","lang":"en"}"""), handoffs.toList())
            assertEquals("https://app.startupbot.ai/billing/handoff#$code", shadowOf(activity).nextStartedActivity.dataString)
            compose.onNodeWithText(code, substring = true).assertDoesNotExist()
            assertNull(shadowOf(activity).nextStartedActivity)
        }
    }

    @Test
    @Config(qualifiers = "en-w390dp-h800dp")
    fun unknownMonthlyRenewalKeepsTheCurrentTitleButOnlyOffersInvoices() {
        val ends = System.currentTimeMillis() + 600000
        withPlanSheet("""{"ready":true,"plan":"plus","ends":$ends,"remaining":20,"chatScope":"$code","models":["example/small"]}""") { handoffs ->
            compose.waitUntil(10_000) {
                compose.onAllNodesWithText("Current plan · Startup AI Plus").fetchSemanticsNodes().isNotEmpty()
            }
            for (tier in BillingTarget.plans) compose.onNodeWithText(tier.name).assertIsNotEnabled()
            compose.onNodeWithText("Buy Startup AI Credit").assertDoesNotExist()
            compose.onNodeWithText("View invoices").assertIsEnabled()
            assertTrue(handoffs.isEmpty())
        }
    }

    @Test
    @Config(qualifiers = "vi-w390dp-h800dp")
    fun renewalRecoveryOpensOnlyTheWebServiceWithoutHandoff() {
        val ends = System.currentTimeMillis() + 600000
        val base = "https://app.startupbot.ai/billing?lang="
        assertEquals(base + "en&view=invoices&entry=service", renewalServiceIntent("fr").dataString)
        withPlanSheet("""{"ready":true,"plan":"pro","ends":$ends,"remaining":20,"chatScope":"$code","allowedTiers":["pro"],"models":["example/small"]}""") { handoffs ->
            val activity = compose.activity
            compose.waitUntil(10_000) {
                compose.onAllNodesWithText("Gói hiện tại · Startup AI Pro").fetchSemanticsNodes().isNotEmpty()
            }
            for (tier in BillingTarget.plans - BillingTarget.Pro) compose.onNodeWithText(tier.name).assertIsNotEnabled()
            compose.onNodeWithText("Xem hóa đơn").assertIsEnabled()
            compose.onNodeWithText("Mua thêm Startup AI Credit").assertDoesNotExist()
            assertNull(shadowOf(activity).nextStartedActivity)
            compose.onNodeWithText("Quản lý gói").performScrollTo().assertIsEnabled().performClick()
            compose.waitUntil(10_000) { compose.runOnIdle { shadowOf(activity).peekNextStartedActivity() != null } }
            val intent = assertNotNull(shadowOf(activity).nextStartedActivity)
            assertEquals(base + "vi&view=invoices&entry=service", intent.dataString)
            assertNull(intent.extras)
            assertNull(intent.data?.fragment)
            assertTrue(handoffs.isEmpty())
        }
    }

    @Test
    @Config(qualifiers = "en-w390dp-h800dp")
    fun scheduledChangeKeepsManageAndCreditButNoOtherTier() {
        val ends = System.currentTimeMillis() + 600000
        withPlanSheet("""{"ready":true,"plan":"plus","ends":$ends,"remaining":20,"chatScope":"$code","autoRenew":true,"allowedTiers":["plus"],"models":["example/small"]}""") { handoffs ->
            compose.waitUntil(10_000) {
                compose.onAllNodesWithText("Current plan · Startup AI Plus").fetchSemanticsNodes().isNotEmpty()
            }
            compose.onNodeWithText("Manage plan").assertIsEnabled()
            for (tier in BillingTarget.plans - BillingTarget.Plus) compose.onNodeWithText(tier.name).assertIsNotEnabled()
            compose.onNodeWithText("Buy Startup AI Credit").assertIsEnabled()
            compose.onNodeWithText("View invoices").assertIsEnabled()
            assertTrue(handoffs.isEmpty())
        }
    }

    @Test
    @Config(qualifiers = "en-w390dp-h800dp")
    fun pendingDowngradeOffersOnlyThePriorTargetForConfirmation() {
        val ends = System.currentTimeMillis() + 600000
        withPlanSheet("""{"ready":true,"plan":"pro","ends":$ends,"remaining":20,"chatScope":"$code","autoRenew":true,"allowedTiers":["starter"],"models":["example/small"]}""") { handoffs ->
            compose.waitUntil(10_000) {
                compose.onAllNodesWithText("Current plan · Startup AI Pro").fetchSemanticsNodes().isNotEmpty()
            }
            compose.onNodeWithText("Manage plan").assertDoesNotExist()
            compose.onNodeWithText("Downgrade to Starter").assertIsEnabled()
            for (tier in BillingTarget.plans - BillingTarget.Starter) compose.onNodeWithText(tier.name).assertIsNotEnabled()
            compose.onNodeWithText("Buy Startup AI Credit").assertIsEnabled()
            compose.onNodeWithText("View invoices").assertIsEnabled()
            assertTrue(handoffs.isEmpty())
        }
    }

    @Test
    @Config(qualifiers = "en-w390dp-h800dp")
    fun checkoutReturnRechecksPendingOrderThenStopsAndAllowsManualRefresh() {
        val reads = AtomicInteger()
        val pending = """{"ready":false,"resumePlan":"starter"}"""
        val ends = System.currentTimeMillis() + 600000
        val paid = """{"ready":true,"plan":"starter","ends":$ends,"remaining":20,"chatScope":"$code","autoRenew":true,"models":["example/small"]}"""
        withPlanSheet(pending, readStatus = { if (reads.incrementAndGet() > 6) paid else pending }) { handoffs ->
            val activity = compose.activity
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Resume checkout").fetchSemanticsNodes().isNotEmpty() }
            compose.mainClock.advanceTimeBy(30_000)
            assertEquals(1, reads.get())
            compose.onNodeWithText("Resume checkout").performScrollTo().performClick()
            compose.waitUntil(10_000) { compose.runOnIdle { shadowOf(activity).peekNextStartedActivity() != null } }
            assertNotNull(shadowOf(activity).nextStartedActivity)
            compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
            compose.mainClock.advanceTimeBy(60_000)
            assertEquals(2, reads.get())
            compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Resume checkout").fetchSemanticsNodes().isNotEmpty() }
            assertEquals(3, reads.get())
            for ((index, wait) in listOf(2_100L, 5_100L, 10_100L).withIndex()) {
                compose.mainClock.advanceTimeBy(wait)
                compose.waitUntil(10_000) {
                    compose.mainClock.advanceTimeBy(100)
                    compose.runOnIdle { reads.get() == index + 4 }
                }
                compose.waitForIdle()
            }
            compose.mainClock.advanceTimeBy(180_000)
            assertEquals(6, reads.get())
            compose.onNodeWithText("Refresh").performScrollTo().performClick()
            compose.waitUntil(10_000) {
                compose.onAllNodesWithText("Current plan · Startup AI Starter").fetchSemanticsNodes().isNotEmpty()
            }
            compose.onNodeWithText("Resume checkout").assertDoesNotExist()
            assertEquals(7, reads.get())
            assertEquals(listOf("""{"target":"starter","lang":"en"}"""), handoffs.toList())
            assertNull(shadowOf(activity).nextStartedActivity)
        }
    }

    @Test
    @Config(qualifiers = "en-w390dp-h800dp")
    fun status503OffersOnlyInvoiceRecoveryAndRetry() {
        withPlanSheet("{}", statusCode = 503) { handoffs ->
            val activity = compose.activity
            compose.waitUntil(10_000) {
                compose.onAllNodesWithText(activity.getString(R.string.billing_unavailable)).fetchSemanticsNodes().isNotEmpty()
            }
            compose.onNodeWithText(activity.getString(R.string.ui_retry)).assertIsEnabled()
            for (tier in BillingTarget.plans) compose.onNodeWithText(tier.name).assertIsNotEnabled()
            compose.onNodeWithText("Buy Startup AI Credit").assertDoesNotExist()
            assertTrue(handoffs.isEmpty())
            compose.onNodeWithText("View invoices").performScrollTo().assertIsEnabled().performClick()
            compose.waitUntil(10_000) { compose.runOnIdle { shadowOf(activity).peekNextStartedActivity() != null } }
            assertEquals(listOf("""{"target":"billing","lang":"en"}"""), handoffs.toList())
            assertEquals("https://app.startupbot.ai/billing/handoff#$code", shadowOf(activity).nextStartedActivity.dataString)
        }
    }

    @Test
    @Config(qualifiers = "vi-w390dp-h800dp")
    fun pendingOrderKeepsAllPricesButOnlyResumesTheSelectedTier() {
        verifyPendingOrder("""{"ready":false,"resumePlan":"starter"}""", BillingTarget.Starter)
    }

    @Test
    @Config(qualifiers = "vi-w390dp-h800dp")
    fun pendingUpgradeStillShowsTheCurrentPassAndOnlyResumesPro() {
        val ends = System.currentTimeMillis() + 600000
        verifyPendingOrder(
            """{"ready":true,"plan":"plus","ends":$ends,"remaining":20,"autoRenew":false,"models":["example/small"],"pendingUpgrade":"pro"}""",
            BillingTarget.Pro, "Startup AI Plus",
        )
    }

    private fun verifyPendingOrder(status: String, pending: BillingTarget, current: String? = null) {
        withPlanSheet(status) { handoffs ->
            val activity = compose.activity
            compose.waitUntil(10_000) {
                compose.onAllNodesWithText("Đang chờ · ${pending.name}").fetchSemanticsNodes().isNotEmpty()
            }
            if (current != null) compose.onNodeWithText("Gói hiện tại · $current").assertIsDisplayed()
            for (tier in BillingTarget.plans) {
                val row = compose.onNodeWithText(tier.name).performScrollTo().assertIsDisplayed()
                compose.onNodeWithText("${tier.monthlyUsd} USD / tháng").assertIsDisplayed()
                if (tier == pending) row.assertIsEnabled() else row.assertIsNotEnabled()
            }
            compose.onNodeWithText("Xem hóa đơn").assertIsEnabled()
            compose.onNodeWithText("Mua thêm Startup AI Credit").assertDoesNotExist()
            compose.onNodeWithText("Chọn ", substring = true).assertDoesNotExist()
            compose.onNodeWithText("Nâng lên ", substring = true).assertDoesNotExist()
            assertTrue(handoffs.isEmpty())
            assertNull(shadowOf(activity).nextStartedActivity)
            compose.onNodeWithText("Tiếp tục thanh toán").performScrollTo().assertIsEnabled().performClick()
            compose.waitUntil(10_000) { compose.runOnIdle { shadowOf(activity).peekNextStartedActivity() != null } }
            assertEquals(listOf("""{"target":"${pending.id}","lang":"vi"}"""), handoffs.toList())
            assertEquals("https://app.startupbot.ai/billing/handoff#$code", shadowOf(activity).nextStartedActivity.dataString)
            assertNull(shadowOf(activity).nextStartedActivity)
        }
    }

    private fun withPlanSheet(
        status: String, statusCode: Int = 200, readStatus: () -> String = { status },
        verify: (ConcurrentLinkedQueue<String>) -> Unit,
    ) {
        val activity = compose.activity
        shadowOf(activity.packageManager).setInstallSourceInfo(activity.packageName, "installer", null, null, "installer", null, 0)
        val base = "https://mobile.example.invalid"
        val account = requireNotNull(Connection.parse(base)).copy(
            id = "mobile-" + "b".repeat(64), serverEnvironmentId = "startupbot-mobile:$base",
        )
        val handoffs = ConcurrentLinkedQueue<String>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val data = when (req.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"startupbot-mobile:$base","label":"Fixture"}"""
                "/api/mobile-history" -> """{"account":"fixture","historyGeneration":5}"""
                "/api/instances" -> """{"instances":[]}"""
                "/api/mobile-plan/status" -> readStatus()
                "/api/mobile-plan/handoff" -> {
                    handoffs.add(Buffer().also { requireNotNull(req.body).writeTo(it) }.readUtf8())
                    """{"code":"$code"}"""
                }
                else -> throw java.io.IOException("Unexpected fixture request")
            }
            val httpCode = if (req.url.encodedPath == "/api/mobile-plan/status") statusCode else 200
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(httpCode).message("Fixture")
                .header("Content-Type", "application/json").body(data.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val scene = WiringScene(account, "sb_mobile_fixture", http = http, events = {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false)))
                awaitCancellation()
            }
        })
        try {
            compose.setContent { CompanionTheme(darkTheme = true) { AiPlansButton(scene.session, account.id, base) } }
            compose.runOnIdle { scene.session.connect() }
            compose.waitUntil(10_000) { compose.runOnIdle { scene.session.accountWorkspaceScope != null } }
            val link = compose.onNodeWithText(activity.getString(R.string.billing_title))
            if (BuildConfig.BUILD_TYPE != "direct") {
                link.assertDoesNotExist()
                return
            }
            link.performClick()
            verify(handoffs)
        } finally {
            compose.runOnIdle { scene.session.disconnect() }
        }
    }
}
