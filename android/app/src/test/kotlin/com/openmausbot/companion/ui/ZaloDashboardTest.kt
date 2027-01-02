package com.openmausbot.companion.ui

import android.content.ClipboardManager
import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import com.openmausbot.companion.core.*
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "vi-w360dp-h840dp")
class ZaloDashboardTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val shop = ZaloShopSummary("main", "Quán", "active", "shop")
    private val owner = ZaloConnection("ready", "owner", accounts = listOf(shop))
    private val requests = CopyOnWriteArrayList<JsonObject>()
    private val links = Channel<String>(Channel.CONFLATED)

    @Test fun duplicateShopNamesUseThePaperCodeWithoutExposingTheThread() {
        val first = shop.copy(name = "Bếp Mai", thread = "counter-test-001")
        val second = shop.copy(slot = "shop2", name = " BẾP   MAI ", thread = "counter-test-002")
        val stores = ZaloConnection("overview", accounts = listOf(second, shop, first))
        assertEquals("Bếp Mai · B14765C09B", stores.shopLabel(first))
        assertEquals("BẾP MAI · D8464BE576", stores.shopLabel(second))
        assertEquals("Quán", stores.shopLabel(shop))
        for (name in listOf(null, "  ", "12345678")) {
            assertEquals("Zalo · B14765C09B", stores.shopLabel(first.copy(name = name)))
        }
    }

    private fun snapshot(atQuota: Boolean = false, historyExpired: Boolean = false): String {
        fun order(
            id: String, item: String, phase: String, paid: Long,
            ref: String? = "DH001", expired: Boolean = false,
        ) = ZaloDesk.Order(id, id.drop(2).toLong(), 2, "An", phase, listOf(ZaloDesk.Item(item, 2.0)),
            80_000, paid, 0, dispatched = false, pickup = true, hold = false, offerQr = false,
            customerRef = ref, contactExpired = expired, customerDelivery = if (atQuota) "pending" else null)
        val desk = ZaloDesk(
            "main", "shop", if (historyExpired) 12 else 11, 2, true, true, 0, 1,
            ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0), sendLimitReached = atQuota,
            orders = listOf(
                order("DH021", "Cà phê", "kitchen", 0),
                order("DH011", "Trà đào", "done", 20_000, expired = historyExpired),
                order("DH014", "Bánh", "cancelled", 25_000, expired = historyExpired),
                order("DH015", "Đã hết hạn", "done", 0, expired = true),
                order("DH016", "Khách trùng tên", "done", 0, ref = "DH016"),
                order("DH017", "Thiếu mã", "done", 0, ref = null),
            ),
            stock = emptyList(), messages = emptyList(), tickets = emptyList(),
        )
        return Json.encodeToString(ZaloConnection.serializer(), ZaloConnection("desk", desk = desk))
    }

    private fun localSession(scope: CoroutineScope, reply: (JsonObject) -> String): Session {
        val origin = "https://account.example.invalid"
        val connection = requireNotNull(Connection.parse(origin)).copy(
            id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:$origin",
        )
        val background = Dispatcher().executorService
        val inlineInitialLoad = object : ExecutorService by background {
            override fun execute(command: Runnable) {
                if (requests.isEmpty()) command.run() else background.execute(command)
            }
        }
        val http = OkHttpClient.Builder().dispatcher(Dispatcher(inlineInitialLoad)).addInterceptor { chain ->
            val request = chain.request()
            val text = when (request.url.encodedPath) {
                "/.well-known/openmausbot/environment" ->
                    """{"environmentId":"startupbot-mobile:$origin","label":"Test"}"""
                "/api/connections/zalo" -> {
                    val buffer = Buffer()
                    requireNotNull(request.body).writeTo(buffer)
                    val payload = Json.parseToJsonElement(buffer.readUtf8()).jsonObject
                    requests.add(payload)
                    reply(payload)
                }
                else -> error("Unexpected request")
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(text.toResponseBody()).build()
        }.build()
        return Session(scope, object : ConnectionStore {
            override suspend fun load() = connection
            override suspend fun save(connection: Connection) = Unit
            override suspend fun clear() = Unit
        }, object : TokenStore {
            override suspend fun read(connectionId: String) = TokenStore.ReadResult.Found("sb_mobile_fixture")
            override suspend fun save(connectionId: String, token: String) = Unit
            override suspend fun remove(connectionId: String) = Unit
        }, InMemoryOnboardingStore(), { "Test" }, httpClient = http)
    }

    private val quota = "Đã hết lượt gửi."

    private fun waitForInitialQuota() {
        compose.waitUntil(8_000) {
            requests.isNotEmpty() && compose.onAllNodesWithText(quota, substring = true)
                .fetchSemanticsNodes().isNotEmpty()
        }
        assertEquals(JsonPrimitive("desk"), requests.first()["action"])
        assertFalse("revision" in requests.first())
    }

    @Test fun historyIgnoresSearchAndStaysOutOfSharedSlipsWhileQuotaRefreshes() {
        val response = AtomicReference(snapshot(atQuota = true))
        val available = snapshot()
        val expired = snapshot(historyExpired = true)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val session = localSession(scope) { response.get() }
        try {
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (session.restoreState.collectAsState().value == Session.RestoreState.Ready) {
                        Column { ZaloDashboard(session, session.clientEpoch.value, owner, shop, true) {} }
                    }
                }
            }
            fun visible(text: String) = compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
            waitForInitialQuota()
            val initialReads = requests.size
            compose.mainClock.advanceTimeBy(16_000)
            compose.waitUntil(8_000) {
                requests.size > initialReads && compose.onAllNodes(hasContentDescription("Làm mới") and isEnabled())
                    .fetchSemanticsNodes().size == 1
            }
            compose.onNodeWithText(quota, substring = true).assertIsDisplayed()
            compose.onNode(hasSetTextAction()).performTextReplacement("DH021")
            compose.onNodeWithText("Tin cho khách đang chờ gửi").assertIsDisplayed()
            val history = compose.onNodeWithText("Lịch sử khách · 3")
            compose.onNodeWithText("Trà đào", substring = true).assertDoesNotExist()
            history.assertIsDisplayed().performClick()
            compose.onNodeWithText("Đã xong 1 · Đang xử lý 1").assertIsDisplayed()
            compose.onNodeWithText("Còn thu 60.000 ₫").assertIsDisplayed()
            compose.onNodeWithText("Cần hoàn 25.000 ₫").assertIsDisplayed()
            compose.onNodeWithText("DH011 · 2 × Trà đào", substring = true).assertIsDisplayed()
            compose.onNodeWithText("DH014 · 2 × Bánh · 80.000 ₫ · Đã hủy").assertIsDisplayed()
            for (hidden in listOf("DH001", "Đã hết hạn", "Khách trùng tên", "Thiếu mã")) {
                compose.onNodeWithText(hidden, substring = true).assertDoesNotExist()
            }
            compose.onNodeWithContentDescription("Sao chép").performScrollTo().performClick()
            val clipboard = requireNotNull(compose.activity.getSystemService(ClipboardManager::class.java))
            val slip = requireNotNull(clipboard.primaryClip?.getItemAt(0)?.text).toString()
            assertTrue(slip.contains("DH021") && slip.contains("Cà phê"))
            for (hidden in listOf("DH001", "DH011", "DH014", "Trà đào", "Còn thu", "Cần hoàn")) {
                assertFalse(slip.contains(hidden))
            }
            compose.onNodeWithContentDescription("Chia sẻ").performClick()
            val chooser = requireNotNull(shadowOf(compose.activity).nextStartedActivity)
            val shared = requireNotNull(chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java))
            assertEquals(slip, shared.getStringExtra(Intent.EXTRA_TEXT))
            val refresh = compose.onNodeWithContentDescription("Làm mới")
            val beforeUnlock = requests.size
            response.set(available)
            refresh.performClick()
            compose.waitUntil(8_000) { requests.size > beforeUnlock && !visible(quota) }
            assertTrue(requests.take(beforeUnlock + 1).all { "revision" !in it })
            history.assertExists()
            val beforeExpiry = requests.size
            response.set(expired)
            refresh.performClick()
            compose.waitUntil(8_000) { requests.size > beforeExpiry && !visible("Lịch sử khách") }
            assertEquals(JsonPrimitive(11), requests[beforeExpiry]["revision"])
            assertTrue(requests.all { it["action"] == JsonPrimitive("desk") })
            compose.onNodeWithText("Trà đào", substring = true).assertDoesNotExist()
        } finally {
            scope.cancel()
        }
    }

    @Test fun publicAnswersStayEditableDuringRefreshButLockDuringSave() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val refresh = CountDownLatch(1)
        val save = CountDownLatch(1)
        val ticket = ZaloDesk.Ticket("YC-123456", "open", true, 1, messages = emptyList())
        val session = localSession(scope) { request ->
            val saving = request["action"] == JsonPrimitive("answers")
            if (saving) save.await(15, TimeUnit.SECONDS)
            else if (requests.size > 1) refresh.await(15, TimeUnit.SECONDS)
            val desk = ZaloDesk(
                "main", "shop", requests.size.toLong(), if (saving) 3 else 2, true, true, 0, 1,
                ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0), orders = emptyList(), stock = emptyList(),
                tickets = listOf(ticket), messages = emptyList(),
                answers = if (saving) ZaloDesk.Answers("Hours = 9am", true) else ZaloDesk.Answers("Hours = 8am", false),
            )
            Json.encodeToString(ZaloConnection.serializer(), ZaloConnection("desk", desk = desk))
        }
        try {
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (session.restoreState.collectAsState().value == Session.RestoreState.Ready) {
                        Column { ZaloDashboard(session, session.clientEpoch.value, owner, shop, true, ticket.id) {} }
                    }
                }
            }
            val editor = "Câu trả lời công khai"
            val button = "Lưu cho Bot này"
            compose.waitUntil(8_000) { compose.onAllNodesWithText(editor).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText(editor).performClick()
            compose.onNodeWithContentDescription("Làm mới").performClick()
            compose.waitUntil(8_000) { requests.size >= 2 }
            compose.onNodeWithText("Hours = 8am").performTextReplacement("Hours = 9am")
            val toggle = compose.onNodeWithText("Tự trả lời khi khớp")
            toggle.assertIsOff().performScrollTo().performClick().assertIsOn()
            compose.onNodeWithText(button).assertIsNotEnabled()
            refresh.countDown()
            compose.waitUntil(8_000) { compose.onAllNodes(hasText(button) and isEnabled()).fetchSemanticsNodes().size == 1 }
            compose.onNodeWithText(button).performScrollTo().performClick()
            compose.onNodeWithText("Xác nhận").performClick()
            compose.waitUntil(8_000) { requests.last()["action"] == JsonPrimitive("answers") }
            assertEquals(JsonPrimitive("Hours = 9am"), requests.last()["text"])
            assertEquals(JsonPrimitive(true), requests.last()["automatic"])
            toggle.assertIsNotEnabled()
            compose.onNodeWithText("Hours = 9am").assertIsNotEnabled()
            compose.onNodeWithText("Chọn từ AI Twin").assertIsNotEnabled()
            compose.onNodeWithText(editor).performScrollTo().performClick()
            compose.onNodeWithText("Trả lời khách").assertIsNotEnabled()
            save.countDown()
            compose.waitUntil(8_000) { compose.onAllNodes(hasSetTextAction() and isEnabled()).fetchSemanticsNodes().size == 1 }
        } finally {
            refresh.countDown()
            save.countDown()
            scope.cancel()
        }
    }

    @Test fun pausedSendingExplainsTheHoldAndRejectedAnswersStayEditable() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val ticket = ZaloDesk.Ticket("YC-123456", "open", false, 1, messages = emptyList(), draftOnly = true)
        val session = localSession(scope) { request ->
            if (request["action"] == JsonPrimitive("answers")) """{"phase":"invalid_answers"}"""
            else {
                val desk = ZaloDesk("main", "shop", 1, 2, true, true, 0, 1,
                    ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0), sendingPaused = true,
                    orders = emptyList(), stock = emptyList(), messages = emptyList(), tickets = listOf(ticket),
                    answers = ZaloDesk.Answers("Hours = 8am", false))
                Json.encodeToString(ZaloConnection.serializer(), ZaloConnection("desk", desk = desk))
            }
        }
        try {
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (session.restoreState.collectAsState().value == Session.RestoreState.Ready) {
                        Column { ZaloDashboard(session, session.clientEpoch.value, owner, shop, true, ticket.id) {} }
                    }
                }
            }
            fun visible(text: String) = compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
            compose.waitUntil(8_000) { visible("Cửa hàng tạm dừng gửi") }
            assertTrue(visible("Đối chiếu tin chưa rõ kết quả"))
            assertFalse(visible("Dừng câu trả lời này"))
            compose.onNodeWithText("Câu trả lời công khai").performClick()
            compose.onNodeWithText("Hours = 8am").performScrollTo().performTextReplacement("Hours 9am")
            val save = compose.onNodeWithText("Lưu cho Bot này")
            save.performScrollTo().performClick()
            compose.onNodeWithText("Xác nhận").performClick()
            compose.waitUntil(8_000) { visible("Chưa lưu. Mỗi dòng") }
            save.assertIsNotEnabled()
            compose.onNodeWithText("Hours 9am").performTextReplacement("Hours = 9am")
            assertFalse(visible("Chưa lưu. Mỗi dòng"))
            assertEquals(1, requests.count { it["action"] == JsonPrimitive("answers") })
            assertFalse(requests.any { it["action"] == JsonPrimitive("ticketReply") })
        } finally { scope.cancel() }
    }

    @Test fun fullRefreshAtQuotaDoesNotInterruptConfirmation() {
        val desk = ZaloDesk("main", "shop", 1, 2, true, true, 0, 1,
            ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0), phase = "active", canManage = true, sendLimitReached = true,
            orders = emptyList(), stock = emptyList(), messages = emptyList(), tickets = emptyList())
        val response = Json.encodeToString(ZaloConnection.serializer(), ZaloConnection("desk", desk = desk))
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val session = localSession(scope) { response }
        try {
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (session.restoreState.collectAsState().value == Session.RestoreState.Ready) {
                        Column { ZaloDashboard(session, session.clientEpoch.value, owner, shop, true) {} }
                    }
                }
            }
            waitForInitialQuota()
            compose.onNodeWithText("Sổ ca").performClick()
            compose.onNodeWithText("Tạm dừng Bot").performScrollTo().performClick()
            val count = requests.size
            compose.mainClock.advanceTimeBy(16_000)
            compose.onNodeWithText("Xác nhận").assertIsDisplayed()
            assertEquals(count, requests.size)
            compose.onNodeWithText("Hủy").performClick()
            compose.onNodeWithContentDescription("Làm mới").performClick()
            compose.waitUntil(8_000) {
                requests.size > count && compose.onAllNodes(hasContentDescription("Làm mới") and isEnabled())
                    .fetchSemanticsNodes().size == 1
            }
            assertTrue(requests.all { it["action"] == JsonPrimitive("desk") && "revision" !in it })
        } finally { scope.cancel() }
    }

    @Test fun answerReviewOpensMessagesWithoutLookingUpOrResendingTheReply() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val session = localSession(scope) {
            val desk = ZaloDesk("main", "shop", requests.size.toLong(), 2, true, true, 0, 1,
                ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0), answerReview = requests.size == 1,
                orders = emptyList(), stock = emptyList(), messages = emptyList(), tickets = emptyList())
            Json.encodeToString(ZaloConnection.serializer(), ZaloConnection("desk", desk = desk))
        }
        try {
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (session.restoreState.collectAsState().value == Session.RestoreState.Ready) {
                        Column { ZaloDashboard(session, session.clientEpoch.value, owner, shop, true, "YC-held-123") {} }
                    }
                }
            }
            fun visible(text: String) = compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
            compose.waitUntil(8_000) { visible("Đừng gửi lại.") }
            assertTrue(visible("StartupBot bản web") && visible("Dừng câu trả lời này"))
            assertFalse(visible("Không tìm thấy hội thoại") || visible("Chưa có tin nhắn"))
            compose.onNodeWithContentDescription("Làm mới").performClick()
            compose.waitUntil(8_000) { visible("Không còn câu trả lời tự động cần đối chiếu.") }
            assertFalse(visible("Đừng gửi lại."))
            assertTrue(requests.all { it["action"] == JsonPrimitive("desk") && "focusTicket" !in it })
        } finally {
            scope.cancel()
        }
    }

    @Test fun unconfirmedDriverMessageIsVisibleOnlyOnTheDesk() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val order = ZaloDesk.Order("DH001", 1, 2, "An", "shipping", listOf(ZaloDesk.Item("Cà phê", 2.0)),
            80_000, 0, 0, dispatched = true, pickup = false, hold = false, offerQr = false, driverDelivery = "unknown")
        val desk = ZaloDesk("main", "shop", 11, 2, true, true, 0, 1, ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0),
            orders = listOf(order), stock = emptyList(), messages = emptyList(), tickets = emptyList())
        val session = localSession(scope) { Json.encodeToString(ZaloConnection.serializer(), ZaloConnection("desk", desk = desk)) }
        try {
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (session.restoreState.collectAsState().value == Session.RestoreState.Ready) {
                        Column { ZaloDashboard(session, session.clientEpoch.value, owner, shop, true) {} }
                    }
                }
            }
            val warning = "Chưa rõ tài xế đã nhận tin. Hãy gọi xác nhận."
            compose.waitUntil(8_000) { compose.onAllNodesWithText(warning).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText(warning).assertIsDisplayed()
            compose.onNodeWithContentDescription("Sao chép").performScrollTo().performClick()
            val clipboard = requireNotNull(compose.activity.getSystemService(ClipboardManager::class.java))
            val slip = requireNotNull(clipboard.primaryClip?.getItemAt(0)?.text).toString()
            assertTrue(slip.contains("DH001 · Chờ giao"))
            assertFalse(slip.contains("tài xế"))
            compose.onNodeWithContentDescription("Chia sẻ").performClick()
            val chooser = requireNotNull(shadowOf(compose.activity).nextStartedActivity)
            val shared = requireNotNull(chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java))
            assertEquals(slip, shared.getStringExtra(Intent.EXTRA_TEXT))
        } finally {
            scope.cancel()
        }
    }

    @Test fun firstLinkWakesTheWaitingBannerOnceForTheVerifiedOwner() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val show = mutableStateOf(false)
        val session = localSession(scope) { request ->
            val linked = requests.any { it["action"] == JsonPrimitive("activate") }
            val result = when (request["action"]) {
                JsonPrimitive("attention") -> ZaloConnection("attention", binding = owner.binding, connected = linked,
                    attention = if (linked) ZaloAttention("shop", "YC-1", "question", 1) else null)
                JsonPrimitive("list") -> ZaloConnection("overview", binding = owner.binding, slot = "main",
                    accounts = if (linked) listOf(shop) else emptyList())
                JsonPrimitive("begin") -> ZaloConnection("candidate", slot = "main", id = "proposal", accountId = "123",
                    termsVersion = "v1", terms = listOf("Terms"), providerPlan = false, limit = 20)
                JsonPrimitive("activate") -> ZaloConnection("active", slot = "main", thread = "shop")
                JsonPrimitive("desk") -> return@localSession snapshot(atQuota = true)
                else -> error("Unexpected change")
            }
            Json.encodeToString(ZaloConnection.serializer(), result)
        }
        try {
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (session.restoreState.collectAsState().value == Session.RestoreState.Ready) {
                        val epoch = session.clientEpoch.value
                        ZaloAttentionBar(session, epoch, links)
                        CompositionLocalProvider(LocalZaloLinks provides links) {
                            if (show.value) ZaloSheet(session, epoch, true) { show.value = false }
                        }
                    }
                }
            }
            fun polls() = requests.filter { it["action"] == JsonPrimitive("attention") }
            compose.waitUntil(8_000) { polls().size == 1 }
            compose.runOnIdle { links.trySend("other"); show.value = true }
            compose.onNodeWithTag("zalo-token").performTextReplacement("123:fixture")
            compose.onNodeWithTag("zalo-verify").performScrollTo().performClick()
            val approve = "Đồng ý kết nối"
            compose.waitUntil(8_000) { compose.onAllNodesWithText(approve).fetchSemanticsNodes().isNotEmpty() }
            assertEquals(1, polls().size)
            compose.onNodeWithText(approve).performScrollTo().performClick()
            compose.waitUntil(8_000) { polls().size >= 2 }
            compose.runOnIdle { show.value = false }
            compose.onNodeWithText("Khách đang chờ bạn trả lời.").assertIsDisplayed()
            assertEquals(2, polls().size)
            assertEquals(JsonPrimitive("owner"), polls().last()["binding"])
            assertEquals(1, requests.count { it["action"] == JsonPrimitive("activate") })
        } finally {
            scope.cancel()
        }
    }

    @Test fun tapAlertLoadsTheFocusedPageAndSuggestionsOnlyFillItsDraft() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val id = "YC-123456"
        val answer = "Let me check for you."
        val ticket = ZaloDesk.Ticket(
            id, "open", true, 12, messages = listOf(ZaloDesk.Message("Can I park there?", "customer")),
            suggestions = listOf(answer, "Yes, there is parking.", "No parking nearby.", "Fourth option"),
        )
        val other = ZaloDesk.Ticket(
            "YC-000789", "closed", false, 3, messages = listOf(ZaloDesk.Message("Other customer", "customer")),
            suggestions = listOf("Closed suggestion"),
        )
        val previous = ZaloDesk.Ticket(
            "YC-000888", "open", true, 9, messages = listOf(ZaloDesk.Message("Trang trước", "customer")),
            suggestions = listOf("Cảm ơn bạn."),
        )
        val session = localSession(scope) { request ->
            val result = when (request["action"]) {
                JsonPrimitive("attention") -> ZaloConnection("attention", binding = owner.binding, connected = true,
                    attention = ZaloAttention("shop", id, "question", 1))
                JsonPrimitive("list") -> ZaloConnection("overview", binding = owner.binding,
                    accounts = listOf(shop.copy(slot = "shop2", thread = "other"), shop))
                JsonPrimitive("desk") -> {
                    val focused = request["focusTicket"] == JsonPrimitive(id)
                    val desk = ZaloDesk(
                        "main", "shop", 18, 2, true, true, if (focused) 2 else 1, 3,
                        ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0), orders = emptyList(), stock = emptyList(),
                        messages = emptyList(), tickets = if (focused) listOf(other, ticket) else listOf(previous),
                        draftVersions = if (focused) emptyMap() else mapOf(id to 12L),
                    )
                    ZaloConnection("desk", desk = desk)
                }
                else -> error("Unexpected change")
            }
            Json.encodeToString(ZaloConnection.serializer(), result)
        }
        try {
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (session.restoreState.collectAsState().value == Session.RestoreState.Ready) {
                        ZaloAttentionBar(session, session.clientEpoch.value, links)
                    }
                }
            }
            fun waitFor(text: String) = compose.waitUntil(8_000) {
                compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
            }
            val notice = "Khách đang chờ bạn trả lời."
            waitFor(notice)
            compose.onNodeWithText(notice).assertIsDisplayed().performClick()
            waitFor(answer)
            compose.onNodeWithText("Quán · 8D9001D32C").assertIsDisplayed()
            assertEquals(JsonPrimitive("shop"), requests.last()["thread"])
            assertEquals(JsonPrimitive(id), requests.last()["focusTicket"])
            compose.onNodeWithText("Khách đang chờ").assertIsDisplayed()
            compose.onNodeWithText("Hội thoại 123456 · Mới").assertIsDisplayed()
            compose.onNodeWithText("Fourth option").assertDoesNotExist()
            compose.onNodeWithText("Closed suggestion").assertDoesNotExist()
            compose.onNodeWithText("Gửi").assertIsNotEnabled()
            compose.onNodeWithText(answer).assertIsDisplayed().performClick()
            fun draft() = compose.onNode(hasSetTextAction()).fetchSemanticsNode().config[SemanticsProperties.EditableText].text
            assertEquals(answer, draft())
            compose.onNodeWithText("Yes, there is parking.").assertDoesNotExist()
            assertEquals(3, requests.size)
            compose.onNodeWithText("Gửi").performClick()
            compose.onNodeWithText("Gửi vào hội thoại 123456?").assertIsDisplayed()
            compose.onNodeWithText("Hủy").performClick()
            val reply = compose.onNode(hasSetTextAction())
            reply.performTextReplacement("a".repeat(1499) + "🙂")
            compose.onNodeWithText("Vượt 1 ký tự. Tối đa 1.500 ký tự.").assertExists()
            compose.onNodeWithText("Gửi").assertIsNotEnabled()
            reply.performTextReplacement(answer)
            compose.onNodeWithText("Vượt 1 ký tự. Tối đa 1.500 ký tự.").assertDoesNotExist()
            assertEquals(3, requests.size)
            compose.onNodeWithText("Trước").performScrollTo().performClick()
            waitFor("Trang trước")
            assertEquals(JsonPrimitive(1), requests.last()["ticketPage"])
            assertFalse("focusTicket" in requests.last())
            assertEquals("", draft())
            compose.onNodeWithText("Cảm ơn bạn.").assertIsDisplayed()
            compose.onNodeWithContentDescription("Làm mới").performClick()
            compose.waitUntil(8_000) { requests.size >= 5 }
            assertFalse("focusTicket" in requests.last())
            assertEquals(JsonPrimitive(1), requests.last()["ticketPage"])
            assertTrue(requests.none { "text" in it || "consent" in it })
        } finally {
            scope.cancel()
        }
    }
}
