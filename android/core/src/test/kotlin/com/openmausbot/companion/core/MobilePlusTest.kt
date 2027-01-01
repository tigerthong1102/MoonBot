package com.openmausbot.companion.core

import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.util.UUID
import javax.imageio.ImageIO
import java.util.concurrent.ConcurrentLinkedQueue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import kotlin.test.*

class MobilePlusTest {
    private val base = "https://mobile.example.invalid"
    private val connection = requireNotNull(Connection.parse(base)).copy(
        id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:$base",
    )
    private val id = UUID.randomUUID()
    private val starts = ConcurrentLinkedQueue<Request>()
    private val expires = System.currentTimeMillis() + 3600000
    private val active = """{"ready":true,"plan":"plus","ends":$expires,"remaining":41.52,"settling":false,"models":["openrouter/auto","test/small"]}"""
    @Volatile private var status = active
    @Volatile private var generation = 3
    @Volatile private var planCode = 200
    @Volatile private var reply = "{\"text\":\"One\"}\n{\"text\":\" two\"}\n{\"done\":true}\n"
    @Volatile private var beforeResponse = {}
    private val code = "ab12".repeat(16)
    private val subscription = active.replaceFirst("{", """{"chatScope":"$code",""")
    private val renewing = subscription.replaceFirst("{", """{"autoRenew":true,""")
    private val cancelled = subscription.replaceFirst("{", """{"autoRenew":false,""")
    @Volatile private var handoff = """{"code":"$code"}"""
    @Volatile private var handoffStatus = 200
    private val http = OkHttpClient.Builder().addInterceptor { chain ->
        val req = chain.request()
        starts.add(req)
        var type = "application/json"
        val body = when (req.url.encodedPath) {
            "/.well-known/openmausbot/environment" -> """{"environmentId":"startupbot-mobile:$base","label":"Fixture"}"""
            "/api/mobile-history" -> """{"account":"fixture","historyGeneration":$generation}"""
            "/api/mobile-plan/status" -> status
            "/api/mobile-plan/handoff" -> {
                beforeResponse()
                handoff
            }
            "/api/mobile-plan/draft" -> {
                type = "application/x-ndjson; charset=utf-8"
                beforeResponse()
                reply
            }
            else -> throw java.io.IOException("Unexpected test request")
        }
        val code = when {
            req.url.encodedPath == "/api/mobile-plan/handoff" -> handoffStatus
            req.url.encodedPath.startsWith("/api/mobile-plan/") -> planCode
            else -> 200
        }
        Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(code).message("Fixture")
            .header("Content-Type", type)
            .body(body.toResponseBody(type.toMediaType())).build()
    }.build()

    private suspend fun session(scope: CoroutineScope): Session {
        val store = object : ConnectionStore {
            private var registry = ConnectionRegistry(listOf(connection), connection.id)
            override suspend fun load() = registry.activeConnection
            override suspend fun save(connection: Connection) { registry = registry.upsert(connection) }
            override suspend fun clear() { registry = ConnectionRegistry() }
            override suspend fun loadRegistry() = ConnectionRegistryRestore(registry, migratedLegacyConnection = false)
            override suspend fun saveRegistry(registry: ConnectionRegistry) { this.registry = registry.normalized() }
        }
        val tokens = object : TokenStore {
            override suspend fun save(connectionId: String, token: String) {}
            override suspend fun read(connectionId: String) = TokenStore.ReadResult.Found("sb_mobile_fixture")
            override suspend fun remove(connectionId: String) {}
        }
        val session = Session(scope, store, tokens, InMemoryOnboardingStore(), { "Fixture" },
            httpClient = http, instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false)))
                awaitCancellation()
            } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) })
        session.awaitRestored()
        session.connect()
        session.status.first { it == Session.Status.Live }
        return session
    }

    private fun Session.allow(): MobileChatSharing.Choice {
        assertTrue(mobileSharing.set(requireNotNull(mobileSharing.choice.value), true))
        return requireNotNull(mobileSharing.choice.value)
    }

    private fun Request.payload() = Buffer().also { requireNotNull(body).writeTo(it) }.readUtf8()

    @Test fun billingBindsExplicitSelectionsToTheCurrentGatewaySessionAndHistory() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        status = active.replaceFirst("{", """{"autoRenew":false,""")
        val view = assertNotNull(session.mobileBilling(scope))
        assertEquals(BillingTarget.Plus, view.current)
        assertFalse(view.permits(BillingTarget.Plus))
        assertFalse(view.permits(BillingTarget.Starter))
        assertFalse(session.openMobileBilling(view, BillingTarget.Plus, "vi") { fail() })
        assertTrue(starts.none { it.url.encodedPath.endsWith("/handoff") })
        val targets = listOf(BillingTarget.Pro, BillingTarget.Billing)
        for (target in targets) {
            val language = if (target == BillingTarget.Pro) "vi" else "de"
            assertTrue(session.openMobileBilling(view, target, language) { it == code })
        }
        val sent = starts.filter { it.url.encodedPath.endsWith("/handoff") }
        assertEquals(targets.size, sent.size)
        for ((target, req) in targets.zip(sent)) {
            assertEquals("$base/api/mobile-plan/handoff", req.url.toString())
            assertEquals("POST", req.method)
            assertEquals("no-store", req.header("Cache-Control"))
            assertEquals("application/json", req.header("Accept"))
            assertEquals("3", req.header("X-StartupBot-History-Generation"))
            assertEquals("Bearer sb_mobile_fixture", req.header("Authorization"))
            assertTrue(requireNotNull(req.body).isOneShot())
            val lang = if (target == BillingTarget.Pro) "vi" else "en"
            assertEquals("""{"target":"${target.id}","lang":"$lang"}""", req.payload())
        }
        status = renewing
        assertFalse(session.openMobileBilling(view, BillingTarget.Pro, "vi") { fail() })
        val monthly = assertNotNull(session.mobileBilling(scope))
        assertTrue(session.openMobileBilling(monthly, BillingTarget.Starter, "en") { it == code })
        assertTrue(session.openMobileBilling(monthly, BillingTarget.Plus, "vi") { it == code })
        assertEquals("""{"target":"plus","lang":"vi"}""", starts.last { it.url.encodedPath.endsWith("/handoff") }.payload())
        status = cancelled
        assertFalse(session.openMobileBilling(monthly, BillingTarget.Plus, "vi") { fail() })
        val nonRenewing = assertNotNull(session.mobileBilling(scope))
        assertFalse(nonRenewing.permits(BillingTarget.Plus))
        assertFalse(nonRenewing.permits(BillingTarget.Pro))
        assertTrue(session.openMobileBilling(nonRenewing, BillingTarget.Credits, "vi") { it == code })
        assertEquals("""{"target":"credits","lang":"vi"}""", starts.last { it.url.encodedPath.endsWith("/handoff") }.payload())
        session.disconnect()
        assertFalse(session.openMobileBilling(monthly, BillingTarget.Pro, "vi") { fail() })
    }

    @Test fun billingRejectsStaleFreeAndPaidSnapshotsAndChangedHistoryAfterHandoff() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        status = renewing
        val paid = assertNotNull(session.mobileBilling(scope))
        status = """{"ready":false}"""
        assertFalse(session.openMobileBilling(paid, BillingTarget.Max, "en") { fail() })
        val free = assertNotNull(session.mobileBilling(scope))
        assertNull(free.current)
        assertEquals("buy", free.checkoutIntent(BillingTarget.Max))
        assertNull(paid.checkoutIntent(BillingTarget.Plus))
        assertNull(paid.checkoutIntent(BillingTarget.Starter))
        assertNull(free.checkoutIntent(BillingTarget.Billing))
        assertTrue(BillingTarget.plans.all(free::permits))
        generation++
        assertFalse(session.openMobileBilling(free, BillingTarget.Max, "en") { fail() })
        assertTrue(starts.none { it.url.encodedPath.endsWith("/handoff") })
        val fresh = assertNotNull(session.mobileBilling(scope))
        beforeResponse = { generation++ }
        assertFalse(session.openMobileBilling(fresh, BillingTarget.Max, "vi") { fail() })
        assertEquals(1, starts.count { it.url.encodedPath.endsWith("/handoff") })
        session.disconnect()
    }

    @Test fun onlyVerifiedSubscriptionsWithKnownRenewalCanBuyCredits() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        suspend fun permitted(body: String): List<BillingTarget> {
            status = body
            val billing = assertNotNull(session.mobileBilling(scope))
            return BillingTarget.entries.filter(billing::permits)
        }
        val invoices = listOf(BillingTarget.Billing)
        assertEquals(BillingTarget.plans + invoices, permitted("""{"ready":false}"""))
        val pass = active.replaceFirst("{", """{"autoRenew":false,""")
        assertEquals(BillingTarget.plans.drop(2) + invoices, permitted(pass))
        assertEquals(BillingTarget.plans.drop(3) + invoices, permitted(pass.replace("plus", "pro")))
        assertEquals(invoices, permitted(pass.replace("plus", "starter")))
        assertEquals(invoices, permitted(active))
        assertEquals(invoices, permitted(subscription))
        assertEquals(listOf(BillingTarget.Credits) + invoices, permitted(cancelled))
        assertEquals(BillingTarget.entries.toList(), permitted(renewing))
        val monthly = assertNotNull(session.mobileBilling(scope))
        for (held in listOf(renewing.replace("\"settling\":false", "\"settling\":true"),
            renewing.replaceFirst("{", """{"reconciling":true,"""), renewing.replaceFirst("{", """{"receiptReview":true,"""))) {
            assertEquals(invoices, permitted(held))
            assertFalse(session.openMobileBilling(monthly, BillingTarget.Plus, "vi") { fail() })
        }
        status = subscription
        assertFalse(session.openMobileBilling(monthly, BillingTarget.Credits, "vi") { fail() })
        assertFalse(session.openMobileBilling(monthly, BillingTarget.Pro, "vi") { fail() })
        assertTrue(starts.none { it.url.encodedPath.endsWith("/handoff") })
        session.disconnect()
    }

    @Test fun scheduledOrRetryingDowngradesCanOnlyUseTheVerifiedTier() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val pro = renewing.replace("plus", "pro")
        val base = listOf(BillingTarget.Credits, BillingTarget.Billing)
        status = pro
        val original = assertNotNull(session.mobileBilling(scope))
        for ((value, tier) in listOf(
            """["pro"]""" to BillingTarget.Pro, "[]" to null, """["starter"]""" to BillingTarget.Starter,
        )) {
            status = pro.replaceFirst("{", """{"allowedTiers":$value,""")
            val held = assertNotNull(session.mobileBilling(scope))
            val permitted = listOfNotNull(tier) + base
            assertEquals(permitted, BillingTarget.entries.filter(held::permits))
            val chat = assertNotNull(session.mobilePlus(scope))
            assertTrue(chat.sharesHistory(assertNotNull(original.plan)))
            assertTrue(chat.canSend(PlanModels.AUTO))
            assertFalse(session.openMobileBilling(original, BillingTarget.Starter, "en") { fail() })
            for (target in permitted) assertTrue(session.openMobileBilling(held, target, "en") { it == code })
        }
        val retrying = assertNotNull(session.mobileBilling(scope))
        status = pro.replaceFirst("{", """{"allowedTiers":["pro"],""")
        assertFalse(session.openMobileBilling(retrying, BillingTarget.Starter, "en") { fail() })
        status = pro
        assertFalse(session.openMobileBilling(retrying, BillingTarget.Starter, "en") { fail() })
        for (invalid in listOf("null", "true", "{}", """["pro","starter"]""", """["credits"]""",
            """["billing"]""", """["Pro"]""", """[123]""", """["unknown"]""")) {
            status = pro.replaceFirst("{", """{"allowedTiers":$invalid,""")
            val held = assertNotNull(session.mobileBilling(scope))
            assertEquals(base, BillingTarget.entries.filter(held::permits))
        }
        session.disconnect()
    }

    @Test fun allowedTiersNeverGrantAccessBeyondThePassOrSubscription() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val pass = active.replaceFirst("{", """{"autoRenew":false,""")
        val invoices = listOf(BillingTarget.Billing)
        suspend fun verified(body: String, allowed: String): MobileBilling {
            status = body.replaceFirst("{", """{"allowedTiers":$allowed,""")
            return assertNotNull(session.mobileBilling(scope))
        }
        val reviewing = verified(pass, "[]")
        assertEquals(invoices, BillingTarget.entries.filter(reviewing::permits))
        assertTrue(assertNotNull(session.mobilePlus(scope)).canSend(PlanModels.AUTO))
        assertTrue(session.openMobileBilling(reviewing, BillingTarget.Billing, "en") { it == code })
        for (body in listOf(pass, subscription)) {
            val blocked = verified(body, """["starter"]""")
            assertEquals(invoices, BillingTarget.entries.filter(blocked::permits))
        }
        val nonRenewing = verified(cancelled, """["pro"]""")
        assertEquals(listOf(BillingTarget.Credits) + invoices, BillingTarget.entries.filter(nonRenewing::permits))
        val upgrade = pass.replaceFirst("{", """{"pendingUpgrade":"pro",""")
        for (allowed in listOf("[]", """["max"]""")) {
            val blocked = verified(upgrade, allowed)
            assertNull(blocked.resumePlan)
            assertEquals(invoices, BillingTarget.entries.filter(blocked::permits))
        }
        val pending = verified(upgrade, """["pro"]""")
        assertEquals(BillingTarget.Pro, pending.resumePlan)
        assertEquals(listOf(BillingTarget.Pro) + invoices, BillingTarget.entries.filter(pending::permits))
        session.disconnect()
    }

    @Test fun pendingRenewalRecoveryRequiresOnlyTheCurrentTierAndNeverIssuesCheckout() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val recovery = subscription.replaceFirst("{", """{"allowedTiers":["plus"],""")
        status = recovery
        val original = assertNotNull(session.mobileBilling(scope))
        assertEquals(listOf(BillingTarget.Plus), BillingTarget.entries.filter(original::permitsRenewalService))
        assertEquals(listOf(BillingTarget.Billing), BillingTarget.entries.filter(original::permits))
        assertTrue(session.openMobileRenewalService(original, BillingTarget.Plus) { true })
        assertFalse(session.openMobileBilling(original, BillingTarget.Plus, "vi") { fail() })
        assertFalse(session.openMobileRenewalService(original, BillingTarget.Pro) { fail() })
        for (changed in listOf(
            subscription, active.replaceFirst("{", """{"allowedTiers":["plus"],"""),
            recovery.replace("""["plus"]""", "[]"), recovery.replace("""["plus"]""", """["starter"]"""),
            recovery.replace("""["plus"]""", """["plus","plus"]"""), recovery.replace("""["plus"]""", """"plus""""),
            recovery.replaceFirst("{", """{"autoRenew":null,"""), recovery.replaceFirst("{", """{"autoRenew":"true","""),
            recovery.replaceFirst("{", """{"autoRenew":true,"""), recovery.replaceFirst("{", """{"autoRenew":false,"""),
            recovery.replaceFirst("{", """{"receiptReview":true,"""),
        )) {
            status = changed
            val fresh = assertNotNull(session.mobileBilling(scope))
            assertFalse(BillingTarget.entries.any(fresh::permitsRenewalService))
            assertFalse(session.openMobileRenewalService(original, BillingTarget.Plus) { fail() })
        }
        status = recovery
        generation++
        assertFalse(session.openMobileRenewalService(original, BillingTarget.Plus) { fail() })
        assertTrue(starts.none { it.url.encodedPath.endsWith("/handoff") })
        session.disconnect()
    }

    @Test fun onlyAStatus503CanRecoverInvoicesWithoutEnablingPurchasesOrTrial() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        for (unverified in listOf(403, 404, 409, 429, 500)) {
            planCode = unverified
            assertNull(session.mobileBilling(scope))
        }
        planCode = 503
        assertEquals(MobilePlusCheck.Unavailable, session.checkMobilePlus(scope))
        val degraded = assertNotNull(session.mobileBilling(scope))
        assertTrue(degraded.statusUnavailable)
        assertEquals(listOf(BillingTarget.Billing), BillingTarget.entries.filter(degraded::permits))
        assertFalse(session.openMobileBilling(degraded, BillingTarget.Starter, "en") { fail() })
        assertTrue(session.openMobileBilling(degraded, BillingTarget.Billing, "en") { it == code })
        planCode = 200
        status = """{"ready":false}"""
        assertFalse(session.openMobileBilling(degraded, BillingTarget.Billing, "en") { fail() })
        val inactive = assertNotNull(session.mobileBilling(scope))
        planCode = 503
        assertFalse(session.openMobileBilling(inactive, BillingTarget.Starter, "en") { fail() })
        generation++
        assertFalse(session.openMobileBilling(degraded, BillingTarget.Billing, "en") { fail() })
        assertEquals("""{"target":"billing","lang":"en"}""", starts.single { it.url.encodedPath.endsWith("/handoff") }.payload())
        session.disconnect()
    }

    @Test fun unfinishedCheckoutAllowsOnlyThePendingTierAndInvoicesWithoutGrantingChat() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        for (tier in BillingTarget.plans) {
            status = """{"ready":false,"resumePlan":"${tier.id}"}"""
            val pending = assertNotNull(session.mobileBilling(scope))
            assertNull(pending.current)
            assertNull(pending.plan)
            assertEquals(tier, pending.resumePlan)
            assertEquals(MobilePlusCheck.Inactive, session.checkMobilePlus(scope))
            assertEquals(listOf(tier, BillingTarget.Billing), BillingTarget.entries.filter(pending::permits))
        }
        val pending = assertNotNull(session.mobileBilling(scope))
        assertFalse(session.openMobileBilling(pending, BillingTarget.Plus, "vi") { fail() })
        assertFalse(session.openMobileBilling(pending, BillingTarget.Credits, "vi") { fail() })
        assertTrue(starts.none { it.url.encodedPath.endsWith("/handoff") })
        assertTrue(session.openMobileBilling(pending, BillingTarget.Ultra, "vi") { it == code })
        assertTrue(session.openMobileBilling(pending, BillingTarget.Billing, "vi") { it == code })
        assertEquals(listOf("""{"target":"ultra","lang":"vi"}""", """{"target":"billing","lang":"vi"}"""),
            starts.filter { it.url.encodedPath.endsWith("/handoff") }.map { it.payload() })
        session.disconnect()
    }

    @Test fun onlyTheVerifiedMonthlyUpgradeCanResumeWhileSettling() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val pending = subscription.replace("\"settling\":false", "\"settling\":true")
            .replaceFirst("{", """{"autoRenew":true,"reconciling":true,"receiptReview":false,"resumeUpgrade":"pro","allowedTiers":["pro"],""")
        status = pending
        val view = assertNotNull(session.mobileBilling(scope))
        assertEquals(BillingTarget.Plus, view.current)
        assertEquals(BillingTarget.Pro, view.resumePlan)
        assertEquals(listOf(BillingTarget.Pro, BillingTarget.Billing), BillingTarget.entries.filter(view::permits))
        for (invalid in listOf(pending.replace("pro", "starter"), pending.replace("[\"pro\"]", "[]"),
            pending.replace("\"receiptReview\":false", "\"receiptReview\":true"))) {
            status = invalid
            assertNull(session.mobileBilling(scope))
        }
    }

    @Test fun pendingUpgradeKeepsPassChatButRestrictsBillingToTheHigherTierAndInvoices() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val pass = active.replaceFirst("{", """{"autoRenew":false,""")
        status = pass
        val original = assertNotNull(session.mobilePlus(scope))
        val pending = pass.replaceFirst("{", """{"pendingUpgrade":"pro",""")
        status = pending
        val view = assertNotNull(session.mobileBilling(scope))
        assertEquals(BillingTarget.Plus, view.current)
        assertEquals(BillingTarget.Pro, view.resumePlan)
        assertEquals(listOf(BillingTarget.Pro, BillingTarget.Billing), BillingTarget.entries.filter(view::permits))
        assertTrue(original.sharesHistory(assertNotNull(view.plan)))
        assertEquals("One two", session.sendPlus(original, session.allow(), id, PlanModels.AUTO, "Hello", emptyList()) {}?.answer)
        assertFalse(session.openMobileBilling(view, BillingTarget.Max, "vi") { fail() })
        for (changed in listOf(pass, pending.replace("\"pro\"", "\"max\""))) {
            status = changed
            assertFalse(session.openMobileBilling(view, BillingTarget.Pro, "vi") { fail() })
        }
        for (invalid in listOf(
            pending.replace("\"pro\"", "\"starter\""), pending.replace("\"pro\"", "\"plus\""),
            pending.replace("\"pro\"", "\"credits\""), pending.replace("\"pro\"", "\"billing\""),
            pending.replace("\"autoRenew\":false", "\"autoRenew\":true"),
            pending.replace("\"settling\":false", "\"settling\":true"),
            pending.replaceFirst("{", """{"chatScope":"$code","""),
            """{"ready":false,"pendingUpgrade":"pro"}""",
        )) {
            status = invalid
            assertNull(session.mobileBilling(scope))
        }
        assertTrue(starts.none { it.url.encodedPath.endsWith("/handoff") })
        status = pending
        assertTrue(session.openMobileBilling(view, BillingTarget.Pro, "vi") { it == code })
        assertEquals("""{"target":"pro","lang":"vi"}""", starts.single { it.url.encodedPath.endsWith("/handoff") }.payload())
        session.disconnect()
    }

    @Test fun changedOrInvalidResumableOrdersCannotBecomeNewPurchases() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        status = """{"ready":false}"""
        val free = assertNotNull(session.mobileBilling(scope))
        val starter = """{"ready":false,"resumePlan":"starter"}"""
        status = starter
        assertFalse(session.openMobileBilling(free, BillingTarget.Starter, "en") { fail() })
        val pending = assertNotNull(session.mobileBilling(scope))
        for (changed in listOf("""{"ready":false}""", starter.replace("starter","plus"), active)) {
            status = changed
            assertFalse(session.openMobileBilling(pending, BillingTarget.Starter, "en") { fail() })
        }
        for (invalid in listOf(
            starter.replace("starter", "credits"), starter.replace("starter", "billing"),
            starter.replace("starter", "Starter"), starter.replace("\"starter\"", "null"),
            starter.replaceFirst("{", """{"paid":true,"""), starter.replaceFirst("{", """{"review":true,"""),
            active.replaceFirst("{", """{"resumePlan":"starter","""),
        )) {
            status = invalid
            assertNull(session.mobileBilling(scope))
        }
        assertTrue(starts.none { it.url.encodedPath.endsWith("/handoff") })
        session.disconnect()
    }

    @Test fun billingNeverLaunchesOnUnverifiedStatusOrUnexpectedHandoffData() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        planCode = 403
        assertNull(session.mobileBilling(scope))
        planCode = 200
        status = """{"ready":false,"pending":true}"""
        assertNull(session.mobileBilling(scope))
        status = renewing
        val view = assertNotNull(session.mobileBilling(scope))
        for (body in listOf("""{"code":"${code.uppercase()}"}""", """{"code":"$code","url":"https://example.invalid"}""",
            """{"code":"$code#"}""", """{"code":null}""", """{"code":"short"}""")) {
            handoff = body
            assertFalse(session.openMobileBilling(view, BillingTarget.Ultra, "en") { fail() })
        }
        handoff = """{"code":"$code"}"""
        handoffStatus = 503
        assertFalse(session.openMobileBilling(view, BillingTarget.Credits, "vi") { fail() })
        handoffStatus = 401
        assertFalse(session.openMobileBilling(view, BillingTarget.Billing, "vi") { fail() })
        assertEquals(Session.Status.Unauthorized, session.status.value)
        session.disconnect()
    }

    @Test fun signedInSessionUsesOnlyItsGatewayAndExplicitSelectionAndConsent() = runTest {
        val session = session(backgroundScope)
        val plan = assertNotNull(session.mobilePlus(assertNotNull(session.accountWorkspaceScope)))
        assertEquals(41.52, plan.remaining)
        assertEquals(listOf(PlanModels.AUTO, "test/small"), plan.models)
        val denied = assertNotNull(session.mobileSharing.choice.value)
        assertNull(session.sendPlus(plan, denied, id, PlanModels.AUTO, "Hello", emptyList()) { fail() })
        val approved = session.allow()
        assertNull(session.sendPlus(plan, approved, id, "other/model", "Hello", emptyList()) { fail() })
        val pieces = mutableListOf<String>()
        val history = listOf(PlusTurn(plan, "Earlier", "Answer"))
        assertEquals("One two", session.sendPlus(plan, approved, id, PlanModels.AUTO, "Hello", history) { pieces.add(it) }?.answer)
        assertEquals(listOf("One", " two"), pieces)
        val requests = starts.filter { it.url.encodedPath.startsWith("/api/mobile-plan/") }
        assertEquals(listOf("/api/mobile-plan/status", "/api/mobile-plan/draft"), requests.map { it.url.encodedPath })
        assertTrue(starts.all { it.url.host == "mobile.example.invalid" && it.url.isHttps })
        for (req in requests) {
            assertEquals("POST", req.method)
            assertEquals("Bearer sb_mobile_fixture", req.header("Authorization"))
            assertEquals("3", req.header("X-StartupBot-History-Generation"))
            assertEquals("no-store", req.header("Cache-Control"))
        }
        assertEquals("application/json", requests.first().header("Accept"))
        assertEquals("{}", requests.first().payload())
        val draft = requests.last()
        assertTrue(requireNotNull(draft.body).isOneShot())
        assertEquals("application/x-ndjson", draft.header("Accept"))
        val body = CompanionJson.parseToJsonElement(draft.payload()).jsonObject
        assertEquals(setOf("id", "model", "text", "history", "stream"), body.keys)
        assertEquals(id.toString(), body.getValue("id").jsonPrimitive.content)
        assertEquals("openrouter/auto", body.getValue("model").jsonPrimitive.content)
        assertEquals("Earlier", body.getValue("history").jsonArray.single().jsonObject.getValue("question").jsonPrimitive.content)
        session.disconnect()
    }

    @Test fun fallbackExpiresExactlyAtTheNextResetEvenWhenThePlanIsStillLive() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val reset = expires - 60_000L
        val full = active.replace("41.52", "0").replaceFirst("{", """{"exhausted":true,""")
        status = full.replaceFirst("{", """{"next":$reset,""")
        val paid = assertNotNull(session.mobilePlus(scope))
        assertTrue(paid.hasConfirmedExhaustion(reset - 1))
        assertFalse(paid.hasConfirmedExhaustion(reset))
        assertFalse(paid.hasConfirmedExhaustion(reset + 1))
        for (stale in listOf(-1, 0, 1)) {
            status = full.replaceFirst("{", """{"next":$stale,""")
            val old = assertNotNull(session.mobilePlus(scope))
            assertFalse(old.permitsFallback(paid, idle = true, dispatched = false, allowed = true))
        }
        status = full
        val noReset = assertNotNull(session.mobilePlus(scope))
        assertTrue(noReset.hasConfirmedExhaustion(expires - 1))
        assertFalse(noReset.hasConfirmedExhaustion(expires))
        session.disconnect()
    }

    @Test fun verifiedMonthlyCreditAtZeroCannotOverridePendingReceiptsOrTriggerFallback() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val original = assertNotNull(session.mobilePlus(scope))
        fun read(body: String) = assertNotNull(MobilePlus.read(original.clientID, scope,
            CompanionClient.MobileHistoryScope("fixture", 3), CompanionJson.parseToJsonElement(body).jsonObject))
        val zero = active.replace("41.52", "0").replaceFirst("{", """{"creditAvailable":true,""")
        val monthly = zero.replaceFirst("{", """{"chatScope":"${"a".repeat(64)}",""")
        val paid = read(monthly)
        assertFalse(read(zero).canSend("test/small"))
        assertTrue(paid.canSend("test/small"))
        assertFalse(paid.canSend("test/unlisted"))
        for (flag in listOf("pending", "review", "receiptReview", "reconciling", "exhausted", "settling")) {
            val held = read(monthly.replaceFirst(""""settling":false,""", "").replaceFirst("{", """{"$flag":true,"""))
            assertFalse(held.canSend("test/small"))
            assertFalse(held.hasConfirmedExhaustion(System.currentTimeMillis()))
        }
        session.disconnect()
    }

    @Test fun explicitExhaustionRequiresTheSameLiveOwnerAndAnIdleNewRequest() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val original = assertNotNull(session.mobilePlus(scope))
        val zero = active.replace("41.52", "0")
        val full = zero.replaceFirst("{", """{"exhausted":true,""")
        fun read(body: String, who: String = "fixture", live: Long = scope.liveEpoch, generation: Long = 3) =
            assertNotNull(MobilePlus.read(original.clientID, scope.copy(liveEpoch = live),
                CompanionClient.MobileHistoryScope(who, generation), CompanionJson.parseToJsonElement(body).jsonObject))
        val pending = listOf("pending", "review", "receiptReview", "reconciling").map { full.replaceFirst("{", """{"$it":true,""") }
        for (body in pending + listOf(zero, full.replace("false", "true"), full.replace("plus", "pro"),
                full.replace("""remaining":0""", """remaining":1"""), full.replace(expires.toString(), (expires + 1).toString()))) {
            assertFalse(read(body).permitsFallback(original, idle = true, dispatched = false, allowed = true))
        }
        val paid = read(full)
        assertTrue(paid.permitsFallback(original, idle = true, dispatched = false, allowed = true))
        assertFalse(paid.permitsFallback(original, idle = false, dispatched = false, allowed = true))
        assertFalse(paid.permitsFallback(original, idle = true, dispatched = true, allowed = true))
        assertFalse(paid.permitsFallback(original, idle = true, dispatched = false, allowed = false))
        assertFalse(read(full, who = "another").permitsFallback(original, true, false, true))
        assertFalse(read(full, generation = 4).permitsFallback(original, true, false, true))
        assertFalse(read(full, live = scope.liveEpoch + 1).permitsFallback(original, true, false, true))
        assertTrue(starts.none { it.url.encodedPath.endsWith("/draft") })
        session.disconnect()
    }

    private fun jpeg(width: Int, height: Int): PendingMessageAttachment {
        val output = ByteArrayOutputStream()
        check(ImageIO.write(BufferedImage(width, height, BufferedImage.TYPE_INT_RGB), "jpg", output))
        return PendingMessageAttachment(data = output.toByteArray(), name = "one.jpg",
            mime = "image/jpeg", kind = PendingMessageAttachment.Kind.IMAGE)
    }

    @Test fun combinedPhotoAndDocumentBudgetStopsOversizeBatchesBeforeDispatch() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val approved = session.allow()
        status = active.replaceFirst("{", """{"images":true,"attachments":true,""")
        val plan = assertNotNull(session.mobilePlus(scope))
        val large = jpeg(1024, 1024)
        val photos = List(4) { large }
        val small = jpeg(512, 512)
        assertTrue(PlusAttachments.accepts(plan, List(10) { small }))
        assertTrue(PlusAttachments.accepts(plan, photos.take(3)))
        assertFalse(PlusAttachments.accepts(plan, photos.take(3) + listOf(small, small)))
        assertFalse(PlusAttachments.accepts(plan, List(4) { jpeg(512, 513) }))
        assertFalse(PlusAttachments.accepts(plan, List(4) { jpeg(513, 512) }))
        assertFalse(PlusAttachments.accepts(plan, listOf(jpeg(1601, 10))))
        assertEquals(PlusAttachments.Status.TOO_LARGE, PlusAttachments.status(plan, photos))
        fun doc(text: String) = PendingMessageAttachment(data = text.toByteArray(), name = "a.txt",
            mime = "text/plain", kind = PendingMessageAttachment.Kind.FILE)
        val mixed = photos.take(3) + doc("界".repeat(375) + "aa")
        assertEquals(PlusAttachments.Status.READY, PlusAttachments.status(plan, mixed, "Read"))
        assertEquals(PlusAttachments.Status.TOO_LARGE, PlusAttachments.status(plan, mixed, "Read!"))
        assertEquals(PlusAttachments.Status.TOO_LARGE, PlusAttachments.status(plan, listOf(doc("界".repeat(3400)))))
        assertEquals(PlusAttachments.Status.TOO_LARGE, PlusAttachments.status(plan, List(2) { doc("界".repeat(1700)) }))
        val quoted = listOf(doc("\"".repeat(4901) + "a"))
        assertEquals(PlusAttachments.Status.TOO_LARGE, PlusAttachments.status(plan, quoted))
        val plain = listOf(doc("a".repeat(9803)))
        assertEquals(PlusAttachments.Status.READY, PlusAttachments.status(plan, plain, "Read"))
        assertEquals(PlusAttachments.Status.TOO_LARGE, PlusAttachments.status(plan, plain, "\"".repeat(1000)))
        for (files in listOf(photos, quoted, mixed)) {
            assertNull(session.sendPlus(plan, approved, UUID.randomUUID(), PlanModels.AUTO, "Photo", emptyList(), files,
                { fail("Over-budget batch must stay editable") }) {})
        }
        assertTrue(starts.none { it.url.encodedPath.endsWith("/draft") })
        session.disconnect()
    }

    @Test fun imageAllowlistRejectsAutoBeforeDispatchAndAcceptsTheSameFileOnAnEligibleModel() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val approved = session.allow()
        val photo = jpeg(16, 16)
        status = active.replaceFirst("{", """{"images":true,"imageModels":["test/small"],""")
        val plan = assertNotNull(session.mobilePlus(scope))
        assertFalse(plan.supportsImages(PlanModels.AUTO))
        assertTrue(plan.supportsImages("test/small"))
        assertNull(session.sendPlus(plan, approved, id, PlanModels.AUTO, "Photo", emptyList(), listOf(photo),
            { fail("Unlisted model") }) {})
        assertTrue(starts.none { it.url.encodedPath.endsWith("/draft") })
        assertNotNull(session.sendPlus(plan, approved, id, "test/small", "Photo", emptyList(), listOf(photo), {}) {})
        assertEquals(1, starts.count { it.url.encodedPath.endsWith("/draft") })
        session.disconnect()
    }

    @Test fun verifiedAttachmentFlagsGateTheEntireOneShotMessageAndFilesDoNotEnterHistory() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val approved = session.allow()
        fun file(text: String) = PendingMessageAttachment(data = text.toByteArray(), name = "a.txt",
            mime = "text/plain", kind = PendingMessageAttachment.Kind.FILE)
        val doc = file("Nội dung")
        val photo = jpeg(16, 16)
        var dispatched = false
        val bare = assertNotNull(session.mobilePlus(scope))
        fun returned(client: UUID = bare.clientID, epoch: Long = scope.clientEpoch, generation: Long = 3) =
            assertNotNull(MobilePlus.read(client, scope.copy(clientEpoch = epoch, liveEpoch = scope.liveEpoch + 1),
                CompanionClient.MobileHistoryScope("fixture", generation), CompanionJson.parseToJsonElement(active).jsonObject))
        assertTrue(bare.sharesHistory(returned()))
        assertFalse(bare.sharesHistory(returned(UUID.randomUUID())))
        assertFalse(bare.sharesHistory(returned(epoch = scope.clientEpoch + 1)))
        assertFalse(bare.sharesHistory(returned(generation = 4)))
        assertNull(session.sendPlus(bare, approved, id, PlanModels.AUTO, "Read", emptyList(), listOf(doc), { dispatched = true }) {})
        assertFalse(dispatched)
        status = active.replace("\"ready\":true", "\"ready\":true,\"attachments\":true")
        val docs = assertNotNull(session.mobilePlus(scope))
        assertTrue(PlusAttachments.accepts(docs, listOf(doc)))
        assertFalse(PlusAttachments.accepts(docs, listOf(doc, photo)))
        assertFalse(PlusAttachments.accepts(docs, listOf(file("a\u0000b"))))
        assertFalse(PlusAttachments.accepts(docs, listOf(file("☃".repeat(3400)))))
        assertFalse(PlusAttachments.accepts(docs, List(11) { doc }))
        assertTrue(starts.none { it.url.encodedPath.endsWith("/draft") })
        status = status.replace("\"ready\":true", "\"ready\":true,\"images\":true")
        val plan = assertNotNull(session.mobilePlus(scope))
        assertFalse(PlusAttachments.accepts(plan, List(11) { photo }))
        val turn = assertNotNull(session.sendPlus(plan, approved, id, PlanModels.AUTO, "Read", emptyList(),
            listOf(doc, photo), { dispatched = true }) {})
        assertTrue(dispatched)
        assertEquals(listOf("a.txt", "one.jpg"), turn.attachmentNames)
        val data = CompanionJson.parseToJsonElement(starts.last { it.url.encodedPath.endsWith("/draft") }.payload()).jsonObject
        val sent = data.getValue("attachments").jsonObject
        assertEquals("a.txt\nNội dung", sent.getValue("documents").jsonArray.single().jsonPrimitive.content)
        assertTrue(sent.getValue("images").jsonArray.single().jsonPrimitive.content.startsWith("data:image/jpeg;base64,/9j/"))
        assertNotNull(session.sendPlus(plan, approved, UUID.randomUUID(), PlanModels.AUTO, "Next", listOf(turn)) {})
        val next = starts.last { it.url.encodedPath.endsWith("/draft") }.payload()
        assertTrue("a.txt" !in next && "attachments" !in next)
        session.disconnect()
    }

    @Test fun receiptReviewIsDistinctFromOtherHoldsAndPreservesTheSameOwner() {
        val scope = AccountWorkspaceScope(connection.id, requireNotNull(PhoneTwinOwner.from(connection)), 1, 1)
        val owner = CompanionClient.MobileHistoryScope("fixture", 1)
        fun read(body: String) = assertNotNull(MobilePlus.read(id, scope, owner,
            CompanionJson.parseToJsonElement(body).jsonObject))
        val ready = read(active)
        for (flag in listOf("pending", "review", "receiptReview", "reconciling")) {
            val held = read(active.replaceFirst("{", """{"$flag":true,"""))
            assertEquals(flag == "receiptReview", held.receiptReview, flag)
            assertFalse(held.canSend(PlanModels.AUTO), flag)
            assertTrue(ready.sharesHistory(held), flag)
        }
        assertTrue(ready.canSend(PlanModels.AUTO))
    }

    @Test fun onlyExplicitBillingStatusCanDetermineRenewal() {
        val scope = AccountWorkspaceScope(connection.id, requireNotNull(PhoneTwinOwner.from(connection)), 1, 1)
        val owner = CompanionClient.MobileHistoryScope("fixture", 1)
        fun read(body: String) = assertNotNull(MobilePlus.read(id, scope, owner,
            CompanionJson.parseToJsonElement(body).jsonObject))
        val unknown = read(active)
        assertNull(unknown.autoRenew)
        for (renew in listOf(true, false)) {
            val plan = read(active.replaceFirst("{", "{\"autoRenew\":$renew,"))
            assertEquals(renew, plan.autoRenew)
            assertTrue(plan.sharesHistory(unknown))
        }
    }

    @Test fun everyKnownTierHasItsOwnLabelAndContext() {
        val scope = AccountWorkspaceScope(connection.id, requireNotNull(PhoneTwinOwner.from(connection)), 1, 1)
        val owner = CompanionClient.MobileHistoryScope("fixture", 1)
        val clientID = UUID.randomUUID()
        fun read(tier: String) = assertNotNull(MobilePlus.read(clientID, scope, owner,
            CompanionJson.parseToJsonElement(active.replace("plus", tier)).jsonObject))
        for (label in listOf("Starter", "Plus", "Pro", "Super", "Max", "Ultra")) {
            val plan = read(label.lowercase())
            assertEquals("Startup AI $label", plan.name)
            assertEquals(PlanModels.AUTO, PlanModels.initial(plan.models))
            val turn = PlusTurn(plan, "Question", "Answer")
            assertTrue(turn.matches(plan))
            assertFalse(turn.matches(read(if (plan.tier == "plus") "starter" else "plus")))
        }
        for (unknown in listOf("premium", "MAX", "plus ", "")) assertFailsWith<IllegalArgumentException> { read(unknown) }
    }

    @Test fun temporaryStatusFailuresCanBeRetriedAndDifferFromInactivePlans() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        status = """{"ready":false}"""
        assertEquals(MobilePlusCheck.Inactive, session.checkMobilePlus(scope))
        for (flag in listOf("paid", "pending", "review")) {
            status = """{"ready":false,"$flag":true}"""
            assertEquals(MobilePlusCheck.Unavailable, session.checkMobilePlus(scope), flag)
            assertEquals(scope, session.accountWorkspaceScope)
        }
        status = active
        for (inactive in listOf(403, 404)) {
            planCode = inactive
            assertEquals(MobilePlusCheck.Inactive, session.checkMobilePlus(scope))
            assertEquals(scope, session.accountWorkspaceScope)
        }
        for (unavailable in listOf(401, 503)) {
            planCode = unavailable
            assertEquals(MobilePlusCheck.Unavailable, session.checkMobilePlus(scope))
            assertEquals(scope, session.accountWorkspaceScope)
        }
        planCode = 200
        val current = session.checkMobilePlus(scope)
        assertTrue(current is MobilePlusCheck.Active)
        assertTrue(current.plan.canSend(PlanModels.AUTO))
        assertTrue(starts.none { it.url.encodedPath.endsWith("/draft") })
        session.disconnect()
    }

    @Test fun providerAliasesAndRouteVariantsAreAcceptedExactlyAndSentUnchanged() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val approval = session.allow()
        for (id in listOf("~test/model-latest", "test/m+v:tee", "_test/a~b", "a-b/m:free")) {
            status = active.replace("test/small", id)
            val plan = assertNotNull(session.mobilePlus(scope))
            assertTrue(plan.canSend(id))
            assertNotNull(session.sendPlus(plan, approval, UUID.randomUUID(), id, "Prompt", emptyList()) {})
            val request = starts.last { it.url.encodedPath.endsWith("/draft") }.payload()
            assertEquals(id, CompanionJson.parseToJsonElement(request).jsonObject.getValue("model").jsonPrimitive.content)
        }
        for (id in listOf("a/b/c", "a/.bad", "~/x", "a/b:", "a/x:y:z", "a/x:v.1", "a+/b", "a/" + "x".repeat(255))) {
            status = active.replace("test/small", id)
            assertNull(session.mobilePlus(scope), id)
        }
        session.disconnect()
    }

    @Test fun inactiveExpiredAndMalformedGrantsNeverBecomeSelectable() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        for (disabled in listOf("""{"ready":false}""", active.replace("plus", "other"), active.replace("$expires", "1"),
            active.replace("41.52", "101"), active.replace("41.52", "\"95\""), active.replace("test/small", "oops"))) {
            status = disabled
            assertNull(session.mobilePlus(scope))
        }
        for (blocked in listOf(active.replace("41.52", "0"), active.replace("false", "true"),
            active.replace("settling\":false", "receiptReview\":true"),
            active.replaceFirst("{", """{"pending":true,"""),
            active.replaceFirst("{", """{"reconciling":true,"""),
            active.replaceFirst("{", """{"review":true,"""))) {
            status = blocked
            assertFalse(assertNotNull(session.mobilePlus(scope)).canSend(PlanModels.AUTO))
        }
        status = active.replaceFirst("{", """{"reconciling":true,"receiptReview":false,""")
        assertTrue(assertNotNull(session.mobilePlus(scope)).canSend(PlanModels.AUTO))
        session.disconnect()
    }

    @Test fun newSubscriptionScopeRejectsOldHistoryEvenWithTheSamePlanAndEndDate() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val approved = session.allow()
        fun offer(value: String) = active.replaceFirst("{", """{"chatScope":"$value",""")
        val first = "a".repeat(64)
        status = offer(first)
        val plan = assertNotNull(session.mobilePlus(scope))
        assertTrue(plan.sharesHistory(assertNotNull(session.mobilePlus(scope))))
        val turn = assertNotNull(session.sendPlus(plan, approved, id, PlanModels.AUTO, "Hello", emptyList()) {})
        val sent = starts.last { it.url.encodedPath.endsWith("/draft") }
        assertEquals(first, CompanionJson.parseToJsonElement(sent.payload()).jsonObject.getValue("chatScope").jsonPrimitive.content)
        status = offer("b".repeat(64))
        val replacement = assertNotNull(session.mobilePlus(scope))
        assertFalse(plan.sharesHistory(replacement))
        assertNull(session.sendPlus(replacement, approved, id, PlanModels.AUTO, "Next", listOf(turn)) { fail() })
        assertEquals(1, starts.count { it.url.encodedPath.endsWith("/draft") })
        status = offer("A".repeat(64))
        assertNull(session.mobilePlus(scope))
        status = active
        assertFalse(replacement.sharesHistory(assertNotNull(session.mobilePlus(scope))))
        session.disconnect()
    }

    @Test fun noCrossSessionOrHistoryAndNoReplyAfterRevocation() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        assertNull(session.mobilePlus(scope.copy(clientEpoch = scope.clientEpoch + 1)))
        val plan = assertNotNull(session.mobilePlus(scope))
        val old = session.allow()
        val approved = session.allow()
        assertNull(session.sendPlus(plan, old, id, PlanModels.AUTO, "Old", emptyList()) { fail() })
        generation++
        assertNull(session.sendPlus(plan, approved, id, PlanModels.AUTO, "New", emptyList()) { fail() })
        assertTrue(starts.none { it.url.encodedPath.endsWith("/draft") })
        val current = assertNotNull(session.mobilePlus(scope))
        val oldHistory = listOf(PlusTurn(plan, "Previous", "Answer"))
        assertNull(session.sendPlus(current, approved, id, PlanModels.AUTO, "Other owner", oldHistory) { fail() })
        beforeResponse = { session.mobileSharing.set(approved, false) }
        assertNull(session.sendPlus(current, approved, id, PlanModels.AUTO, "Last", emptyList()) { fail() })
        assertEquals(1, starts.count { it.url.encodedPath.endsWith("/draft") })
        session.disconnect()
    }

    @Test fun plusFailureDoesNotRevokeTheActiveMobileAccount() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val plan = assertNotNull(session.mobilePlus(scope))
        val approved = session.allow()
        planCode = 401
        assertNull(session.mobilePlus(scope))
        assertNull(session.sendPlus(plan, approved, id, PlanModels.AUTO, "Hello", emptyList()) { fail() })
        assertEquals(scope, session.accountWorkspaceScope)
        assertEquals(1, starts.count { it.url.encodedPath.endsWith("/draft") })
        session.disconnect()
    }

    @Test fun unrelatedClientCannotBorrowAGrantOrSendThroughAnotherOrigin() = runTest {
        val session = session(backgroundScope)
        val scope = assertNotNull(session.accountWorkspaceScope)
        val plan = assertNotNull(session.mobilePlus(scope))
        val other = CompanionClient(connection, "sb_mobile_other", http)
        assertFailsWith<IllegalArgumentException> {
            other.plusDraft(plan, id, "test/small", "Question", emptyList()) {}
        }
        val desktop = CompanionClient(connection, "desktop", http)
        assertFailsWith<IllegalArgumentException> { desktop.plusStatus(1) {} }
        assertTrue(starts.none { it.url.encodedPath.endsWith("/draft") })
        session.disconnect()
    }

    @Test fun malformedOrIncompleteStreamNeverCompletesOrRetries() = runTest {
        val session = session(backgroundScope)
        val plan = assertNotNull(session.mobilePlus(assertNotNull(session.accountWorkspaceScope)))
        val approval = session.allow()
        val limit = """{"error":"too_large"}"""
        var rejected = 0
        reply = "\n$limit\n"
        assertNull(session.sendPlus(plan, approval, UUID.randomUUID(), "test/small", "Keep", emptyList(),
            onTooLarge = { rejected++ }) { fail() })
        assertEquals(1, rejected)
        val replies = listOf("", "{\"text\":\"partial\"}\n", "{\"done\":true}\n", "{\"error\":\"pending\"}\n",
            "{\"text\":\"partial\"}\n$limit\n", "{\"text\":\" \"}\n$limit\n", "$limit\n{\"done\":true}\n",
            """{"error":"too_large","text":"mixed"}""", """{"error":"too_large","done":false}""",
            reply + "{\"text\":\"trailing\"}\n", "{\"text\":\"bad\",\"done\":true}\n",
            """{"done":true,"truncated":"true"}""", """{"done":true,"truncated":false}""",
            """{"done":true,"truncated":true,"historyTruncated":"false"}""")
        for (stream in replies) {
            reply = stream
            assertNull(session.sendPlus(plan, approval, UUID.randomUUID(), "test/small", "Question", emptyList(),
                onTooLarge = { fail("Unexpected editable retry") }) {})
        }
        assertEquals(replies.size + 1, starts.count { it.url.encodedPath.endsWith("/draft") })
        session.disconnect()
    }

    @Test fun smartAutoDisplaysTheRoutedModelWithoutIncludingItInHistoryOrSwitchingModels() = runTest {
        val session = session(backgroundScope)
        val plan = assertNotNull(session.mobilePlus(assertNotNull(session.accountWorkspaceScope)))
        val approval = session.allow()
        val routed = "openai/gpt-6.2-sol"
        reply = "{\"text\":\"Hi\"}\n{\"done\":true,\"model\":\"$routed\"}\n"
        val auto = assertNotNull(session.sendPlus(plan, approval, id, PlanModels.AUTO, "First", emptyList()) {})
        assertEquals(routed, auto.routedModel)
        val manual = assertNotNull(session.sendPlus(plan, approval, UUID.randomUUID(), "test/small", "Next", listOf(auto)) {})
        assertNull(manual.routedModel)
        val request = starts.last { it.url.encodedPath.endsWith("/draft") }.payload()
        assertFalse(routed in request)
        val payload = CompanionJson.parseToJsonElement(request).jsonObject
        assertEquals("test/small", payload.getValue("model").jsonPrimitive.content)
        assertEquals(setOf("question", "answer"), payload.getValue("history").jsonArray.single().jsonObject.keys)
        reply = "{\"text\":\"Hi\"}\n{\"done\":true,\"model\":\"invalid label\"}\n"
        assertNull(assertNotNull(session.sendPlus(plan, approval, UUID.randomUUID(), PlanModels.AUTO, "Third", listOf(auto)) {}).routedModel)
        session.disconnect()
    }

    @Test fun chargedEmptyCompletionIsFinalAndDoesNotBecomeAnEmptyAssistantMessage() = runTest {
        val session = session(backgroundScope)
        val plan = assertNotNull(session.mobilePlus(assertNotNull(session.accountWorkspaceScope)))
        val approval = session.allow()
        reply = """{"done":true,"truncated":true,"historyTruncated":true}"""
        val empty = assertNotNull(session.sendPlus(plan, approval, id, PlanModels.AUTO, "First", emptyList()) { fail() })
        assertTrue(empty.truncated && empty.historyTruncated)
        assertEquals("", empty.answer)
        assertEquals(1, starts.count { it.url.encodedPath.endsWith("/draft") })
        reply = "{\"text\":\"Partial\"}\n{\"done\":true,\"truncated\":true}\n"
        val second = assertNotNull(session.sendPlus(plan, approval, UUID.randomUUID(), "test/small", "Next", listOf(empty)) {})
        assertTrue(second.truncated)
        assertFalse(second.historyTruncated)
        assertEquals("Partial", second.answer)
        assertFalse("history" in CompanionJson.parseToJsonElement(starts.last { it.url.encodedPath.endsWith("/draft") }.payload()).jsonObject)
        reply = "{\"text\":\"OK\"}\n{\"done\":true}\n"
        val rows = listOf(PlusTurn(plan, "Old", "x".repeat(66_000)), second)
        val last = assertNotNull(session.sendPlus(plan, approval, UUID.randomUUID(), PlanModels.AUTO, "Follow up", rows) {})
        assertTrue(last.historyTruncated)
        assertFalse(last.truncated)
        assertEquals(3, starts.count { it.url.encodedPath.endsWith("/draft") })
        session.disconnect()
    }

    @Test fun bodyBoundsKeepTheNewQuestionIntactAndOnlyRecentPaidContext() {
        val scope = AccountWorkspaceScope(connection.id, requireNotNull(PhoneTwinOwner.from(connection)), 1, 1)
        val owner = CompanionClient.MobileHistoryScope("fixture", 1)
        val plan = assertNotNull(MobilePlus.read(UUID.randomUUID(), scope, owner, CompanionJson.parseToJsonElement(active).jsonObject))
        val rows = (1..8).map { PlusTurn(plan, "Q$it" + "中".repeat(400), "A".repeat(600)) }
        fun body(turns: List<PlusTurn>): kotlinx.serialization.json.JsonObject {
            val bytes = plusBody(id, "test/small", "Next", turns)
            val payload = Buffer().also { bytes.writeTo(it) }
            assertEquals(bytes.contentLength(), payload.size)
            assertTrue(payload.size <= PLUS_REQUEST_LIMIT)
            return CompanionJson.parseToJsonElement(payload.readUtf8()).jsonObject
        }
        val history = body(rows).getValue("history").jsonArray
        assertEquals(rows.map { it.question }, history.map { it.jsonObject.getValue("question").jsonPrimitive.content })
        assertEquals(rows.map { it.answer }, history.map { it.jsonObject.getValue("answer").jsonPrimitive.content })
        val large = (1..12).map { PlusTurn(plan, "Q$it", "中".repeat(4000)) }
        val recent = body(large).getValue("history").jsonArray
        assertEquals(large.takeLast(5).map { it.question }, recent.map { it.jsonObject.getValue("question").jsonPrimitive.content })
        assertTrue(recent.all { it.jsonObject.getValue("answer").jsonPrimitive.content == "中".repeat(4000) })
        val escaped = body(rows + PlusTurn(plan, "Too large", "\n".repeat(33_000)))
        assertEquals("Next", escaped.getValue("text").jsonPrimitive.content)
        assertFalse("history" in escaped)
        assertFailsWith<IllegalArgumentException> { plusBody(id, "test/small", "X".repeat(1001), rows) }
    }
}
