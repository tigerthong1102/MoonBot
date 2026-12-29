package com.openmausbot.companion.ui

import android.graphics.Bitmap
import android.graphics.Color
import java.io.ByteArrayOutputStream
import java.util.UUID
import kotlin.test.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PhoneBotLookTest {
    @Test fun localImagesStillNeedRealPixelsAndAreNeverEnabledForUploads() = kotlinx.coroutines.runBlocking {
        val rules = com.openmausbot.companion.avatar.AvatarImageRules
        for (brand in listOf("avif","heic")) {
            val data = ("0000ftyp" + brand).toByteArray()
            assertIs<com.openmausbot.companion.avatar.PreparedAvatar.Rejected>(rules.prepare(data.inputStream()))
            assertIs<com.openmausbot.companion.avatar.PreparedAvatar.Ready>(
                rules.prepare(data.inputStream(), localPortrait = true)
            )
            assertFailsWith<IllegalArgumentException> { PhoneBotLooks.portrait(data) }
        }
    }

    @Test fun aPhotoOnlyChangesTheChosenAgentAndTheOriginalCanBeRestored() {
        val context = RuntimeEnvironment.getApplication()
        val account = UUID.randomUUID().toString()
        val target = BotLookOwner(account, "agent", 3)
        val source = Bitmap.createBitmap(900, 720, Bitmap.Config.ARGB_8888)
        source.eraseColor(Color.GREEN)
        val jpeg = ByteArrayOutputStream().use {
            assertTrue(source.compress(Bitmap.CompressFormat.JPEG, 95, it))
            PhoneBotLooks.portrait(it.toByteArray())
        }
        try {
            PhoneBotLooks.save(context, target, "animal-cat".toByteArray()) { true }
            assertEquals("animal-cat", PhoneBotLooks.read(context, target)?.mascot)
            PhoneBotLooks.save(context, target, jpeg) { false }
            assertEquals("animal-cat", PhoneBotLooks.read(context, target)?.mascot)
            PhoneBotLooks.save(context, target, jpeg) { true }
            val photo = assertNotNull(PhoneBotLooks.read(context, target.copy(epoch = 4))?.image)
            assertTrue(photo.width in 1..384 && photo.height in 1..384)
            assertTrue(Color.green(photo.getPixel(0, 0)) > 200)
            assertNull(PhoneBotLooks.read(context, target.copy(account = "other")))
            assertNull(PhoneBotLooks.read(context, target.copy(agent = "other")))
            assertFails { PhoneBotLooks.portrait(byteArrayOf(1, 2)) }
            PhoneBotLooks.save(context, target, "animal-dog".toByteArray()) { true }
            val second = target.copy(agent = "other")
            PhoneBotLooks.save(context, second, "animal-dog".toByteArray()) { true }
            assertEquals("animal-dog", PhoneBotLooks.read(context, target)?.mascot)
            assertEquals("animal-dog", PhoneBotLooks.read(context, second.copy(epoch = 4))?.mascot)
            assertNull(PhoneBotLooks.read(context, target)?.image)
            PhoneBotLooks.save(context, target, null) { true }
            assertNull(PhoneBotLooks.read(context, target))
            assertEquals("animal-dog", PhoneBotLooks.read(context, second)?.mascot)
            PhoneBotLooks.save(context, second, null) { true }
            PhoneBotLooks.save(context, target, jpeg) { true }
        } finally {
            PhoneBotLooks.forget(context, account)
        }
        assertNull(PhoneBotLooks.read(context, target))
    }
}
