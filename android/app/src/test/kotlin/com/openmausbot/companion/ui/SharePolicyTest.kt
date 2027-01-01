// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.CompanionEndpoint
import com.openmausbot.companion.core.CompanionEndpointKind
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Fleet
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.MessageDestination
import com.openmausbot.companion.core.ModelSelection
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SharePolicyTest {
    @Test
    fun standaloneShareKeepsTextAndLinksButNeverReceivesFilesOrImages() {
        val desktop = Connection(id = "desktop", name = "Desktop", host = "192.168.1.20", port = 8810)
        val mobile = desktop.copy(id = "phone", name = "Phone", serverEnvironmentId = "startupbot-mobile:fixture")
        val all = listOf(mobile, desktop)
        val text = SharePolicy.SharePreview(textCount = 1, linkCount = 1)
        assertEquals(all.map { it.id }, SharePolicy.computers(all, mobile, text).map { it.id })
        for (preview in listOf(
            text.copy(attachmentNames = listOf("invoice.pdf")),
            text.copy(attachmentNames = listOf("image.png"), imageCount = 1),
        )) {
            assertFalse(SharePolicy.acceptsShare(mobile, preview))
            assertTrue(SharePolicy.acceptsShare(desktop, preview))
            assertEquals(listOf(desktop.id), SharePolicy.computers(all, mobile, preview).map { it.id })
            assertEquals(listOf(desktop.id), SharePolicy.computers(all, desktop, preview).map { it.id })
            assertTrue(SharePolicy.computers(listOf(mobile), mobile, preview).isEmpty())
        }
    }

    @Test
    fun uncertainDeliveryWarnsBeforeTryingAgainAndKeepsThePreparedSend() {
        val timeout = APIError.Transport("timeout")
        assertEquals(ShareText(R.string.share_upload_timeout), SharePolicy.sendTimedOut(false))
        assertEquals(ShareText(R.string.share_unconfirmed), SharePolicy.sendTimedOut(true))
        assertTrue(SharePolicy.shouldPreservePreparedDelivery(timeout))
        for (code in listOf(400, 401, 404)) {
            val rejection = APIError.Status(code, "Rejected")
            assertFalse(SharePolicy.shouldPreservePreparedDelivery(rejection))
            assertTrue(SharePolicy.shouldPreservePreparedDelivery(rejection, alreadyUnconfirmed = true))
        }
        assertEquals(SharePolicy.sendTimedOut(true), SharePolicy.friendlyMessage(timeout, "Air", deliveryPending = true))
        assertEquals(ShareText(R.string.share_offline_unknown), SharePolicy.friendlyMessage(timeout, null))
        assertEquals(ShareText(R.string.share_offline, listOf("Air")), SharePolicy.friendlyMessage(
            APIError.Transport("Couldn't reach unexpected data. Keep StartupBot open and Phone access on, then try again."),
            "Air",
        ))
        assertNull(SharePolicy.instructionValidationMessage("x".repeat(20_000)))
        assertEquals(ShareText(R.string.share_total_limit, listOf(50)), SharePolicy.totalLimit())
    }


    @Test
    fun imageSupportFollowsTheDestinationThreadOverrideInBothDirections() {
        val textDefault = bot("vision-thread").copy(
            modelSelection = ModelSelection("text", "text-model"),
            tasks = listOf(BotTask("thread-vision-thread", "Vision", 1.0, modelSelection = ModelSelection("vision", "vision-model"))),
        )
        val visionDefault = bot("text-thread").copy(
            modelSelection = ModelSelection("vision", "vision-model"),
            tasks = listOf(BotTask("thread-text-thread", "Text", 1.0, modelSelection = ModelSelection("text", "text-model"))),
        )
        val destinations = SharePolicy.destinations(Fleet(listOf(textDefault, visionDefault), emptyList()), setOf("vision"))
        assertTrue(destinations.first { it.id == "bot:vision-thread" }.supportsImages)
        assertFalse(destinations.first { it.id == "bot:text-thread" }.supportsImages)
    }

    @Test
    fun destinationsOmitHiddenBotsAndRequireEveryChannelMemberToSeeImages() {
        val vision = bot("vision").copy(modelSelection = ModelSelection("vision", "v"), createdAt = 3.0)
        val text = bot("text").copy(modelSelection = ModelSelection("text", "t"), createdAt = 2.0)
        val hidden = bot("hidden").copy(hidden = true, modelSelection = ModelSelection("vision", "v"), createdAt = 4.0)
        val room = room("room-1").copy(memberIds = listOf("vision", "text"), createdAt = 1.0)
        val capable = setOf("vision")
        val destinations = SharePolicy.destinations(Fleet(listOf(vision, text, hidden), listOf(room)), capable)
        assertEquals(listOf("bot:vision", "bot:text", "channel:room-1"), destinations.map { it.id })
        assertTrue(destinations.first { it.id == "bot:vision" }.supportsImages)
        assertFalse(destinations.first { it.id == "bot:text" }.supportsImages)
        assertFalse(destinations.first { it.id == "channel:room-1" }.supportsImages)
        assertEquals(MessageDestination.Bot("vision", "thread-vision"), destinations.first().destination)
    }

    @Test
    fun destinationsPreferRecentActivityThenName() {
        val older = bot("zeta").copy(
            createdAt = 1.0,
            messages = listOf(message(1.0)),
        )
        val newer = bot("alpha").copy(
            createdAt = 1.0,
            messages = listOf(message(3.0)),
            tasks = listOf(BotTask("thread-alpha", "Research", 2.0)),
        )
        val destinations = SharePolicy.destinations(Fleet(listOf(older, newer), emptyList()), emptySet())
        assertEquals(listOf("bot:alpha", "bot:zeta"), destinations.map { it.id })
        assertEquals(ShareText(R.string.share_bot_task, listOf("Research")), destinations.first().subtitle)
    }

    @Test
    fun destinationsBreakEqualActivityTiesByNameAscending() {
        val zeta = bot("zeta").copy(
            name = "Zeta",
            createdAt = 5.0,
            messages = listOf(message(5.0)),
        )
        val alpha = bot("alpha").copy(
            name = "Alpha",
            createdAt = 5.0,
            messages = listOf(message(5.0)),
        )
        val destinations = SharePolicy.destinations(Fleet(listOf(zeta, alpha), emptyList()), emptySet())
        assertEquals(listOf("bot:alpha", "bot:zeta"), destinations.map { it.id })
    }

    @Test
    fun rememberedSelectionKeepsALiveChoiceAndFallsBackToTheFirst() {
        val destinations = SharePolicy.destinations(
            Fleet(listOf(bot("a"), bot("b")), emptyList()),
            emptySet(),
        )
        assertEquals("bot:b", SharePolicy.rememberedSelection(destinations, "bot:b"))
        assertEquals("bot:a", SharePolicy.rememberedSelection(destinations, "bot:gone"))
        assertEquals("bot:a", SharePolicy.rememberedSelection(destinations, null))
        assertNull(SharePolicy.rememberedSelection(emptyList(), "bot:a"))
    }

    @Test
    fun imageCompatibilityAndInstructionLimitsGateSend() {
        val vision = SharePolicy.destinations(
            Fleet(listOf(bot("vision").copy(modelSelection = ModelSelection("vision", "v"))), emptyList()),
            setOf("vision"),
        ).single()
        val text = vision.copy(
            id = "bot:text",
            name = "Text",
            supportsImages = false,
            destination = MessageDestination.Bot("text", "thread-text"),
        )
        val preview = SharePolicy.SharePreview(imageCount = 1, attachmentNames = listOf("photo.png"))
        assertNull(SharePolicy.imageCompatibilityMessage(preview, vision))
        assertEquals(
            ShareText(R.string.share_bot_images, listOf("Text")),
            SharePolicy.imageCompatibilityMessage(preview, text),
        )
        assertTrue(SharePolicy.canSend(true, preview, vision, ""))
        assertFalse(SharePolicy.canSend(true, preview, text, ""))
        assertFalse(SharePolicy.canSend(true, SharePolicy.SharePreview(), vision, ""))
        assertEquals(
            ShareText(R.string.share_instruction_limit),
            SharePolicy.instructionValidationMessage("x".repeat(20_001)),
        )
    }

    @Test
    fun classifyAndUrlRulesMatchTheIosAllowList() {
        assertEquals(SharePolicy.StreamKind.IMAGE, SharePolicy.classifyStream("image/png", null))
        assertEquals(SharePolicy.StreamKind.IMAGE, SharePolicy.classifyStream("image/heic", "photo.heic"))
        assertEquals(SharePolicy.StreamKind.FILE, SharePolicy.classifyStream("application/pdf", "notes.pdf"))
        assertEquals(SharePolicy.StreamKind.FILE, SharePolicy.classifyStream(null, "plan.docx"))
        assertEquals(SharePolicy.StreamKind.FILE, SharePolicy.classifyStream("text/plain", "notes.txt"))
        assertEquals(SharePolicy.StreamKind.TEXT, SharePolicy.classifyStream("text/html", null))
        assertEquals(SharePolicy.StreamKind.URL, SharePolicy.classifyStream("text/x-uri", null))
        assertEquals(SharePolicy.StreamKind.IGNORE, SharePolicy.classifyStream("application/zip", "a.zip"))
        assertTrue(SharePolicy.validWebUrl("https://example.com/story"))
        assertFalse(SharePolicy.validWebUrl("file:///tmp/notes.pdf"))
        assertFalse(SharePolicy.validWebUrl("https://"))
        assertTrue(SharePolicy.tooManyItems(5))
        assertFalse(SharePolicy.tooManyItems(4))
    }

    @Test
    fun hostedRouteLabelAndAmbiguousErrorsStaySpecific() {
        val hosted = CompanionEndpoint.create("https://pair.example", CompanionEndpointKind.HOSTED, 0)!!
        val connection = Connection(id = "air", name = "Air", host = "air.local", port = 8810, activeEndpoint = hosted)
        assertEquals(ShareText(R.string.share_https), SharePolicy.routeLabel(connection))
        assertEquals(
            ShareText(R.string.share_automatic),
            SharePolicy.routeLabel(Connection(id = "lan", name = "Lan", host = "10.0.0.2", port = 8810)),
        )
        assertEquals(
            ShareText(R.string.share_expired),
            SharePolicy.friendlyMessage(APIError.Status(401, "revoked"), "Air"),
        )
        assertEquals(
            ShareText(R.string.share_offline, listOf("Air")),
            SharePolicy.friendlyMessage(APIError.Transport("timeout"), "Air"),
        )
        assertEquals(
            ShareText(R.string.share_unlock),
            SharePolicy.friendlyMessage(
                APIError.Transport("Unlock this phone, then try sharing again."),
                "Air",
            ),
        )
        assertEquals(
            ShareText(R.string.share_unavailable),
            SharePolicy.friendlyMessage(
                APIError.Transport(
                    "This saved connection is no longer available on this phone. Remove it and pair again.",
                ),
                "Air",
            ),
        )
        assertEquals(
            SharePolicy.generic(),
            SharePolicy.friendlyMessage(RuntimeException("/data/user/0/com.example/cache/secret.png"), "Air"),
        )
        assertTrue(SharePolicy.shouldPreservePreparedDelivery(APIError.Status(502)))
        assertFalse(SharePolicy.shouldPreservePreparedDelivery(APIError.BadUrl))
        assertTrue(SharePolicy.isImageSupportUnavailable(APIError.Status(404, "missing")))
    }

    private fun message(at: Double) = Message(
        id = "m$at",
        role = Message.Role.BOT,
        kind = Message.Kind.TEXT,
        at = at,
        text = "hi",
    )
}
