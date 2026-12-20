package com.openmausbot.companion.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.net.Uri
import androidx.exifinterface.media.ExifInterface
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class WallpaperOrientationTest {
    @Test
    fun savesRotatedAndMirroredCameraPhotosWithUprightPixels() {
        val context = RuntimeEnvironment.getApplication()
        val source = File(context.cacheDir, "camera.jpg")
        val photo = Bitmap.createBitmap(120, 80, Bitmap.Config.ARGB_8888)
        photo.eraseColor(Color.BLUE)
        Canvas(photo).drawRect(0f, 0f, 60f, 80f, Paint().apply { color = Color.RED })
        source.outputStream().use { assertTrue(photo.compress(Bitmap.CompressFormat.JPEG, 95, it)) }
        photo.recycle()
        val saved = File(context.noBackupFilesDir, "chat-paper.jpg")
        fun save(orientation: Int): Bitmap {
            ExifInterface(source).apply {
                setAttribute(ExifInterface.TAG_ORIENTATION, orientation.toString())
                saveAttributes()
            }
            saveWallpaperPhoto(context, Uri.fromFile(source))
            return requireNotNull(BitmapFactory.decodeFile(saved.path))
        }

        val portrait = save(ExifInterface.ORIENTATION_ROTATE_90)
        assertEquals(80, portrait.width)
        assertEquals(120, portrait.height)
        assertTrue(Color.red(portrait.getPixel(40, 20)) > 200)
        assertTrue(Color.blue(portrait.getPixel(40, 100)) > 200)
        portrait.recycle()

        val selfie = save(ExifInterface.ORIENTATION_FLIP_HORIZONTAL)
        assertEquals(120, selfie.width)
        assertEquals(80, selfie.height)
        assertTrue(Color.blue(selfie.getPixel(20, 40)) > 200)
        assertTrue(Color.red(selfie.getPixel(100, 40)) > 200)
        selfie.recycle()
    }
}
