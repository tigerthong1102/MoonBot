package com.openmausbot.companion.ui

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class WallpaperSampleSizeTest {
    @Test
    fun keepsImagesWithinTheLimitAtFullResolution() {
        assertEquals(1, wallpaperSampleSize(1, 1))
        assertEquals(1, wallpaperSampleSize(1200, 1600))
    }

    @Test
    fun boundsBothOrientationsWithPowerOfTwoSamples() {
        assertEquals(2, wallpaperSampleSize(1601, 900))
        assertEquals(2, wallpaperSampleSize(1200, 3200))
        assertEquals(4, wallpaperSampleSize(3201, 2000))
        assertEquals(4, wallpaperSampleSize(3024, 4032))
        assertEquals(8, wallpaperSampleSize(8192, 4096))
        assertEquals(1 shl 21, wallpaperSampleSize(Int.MAX_VALUE, 1))
    }

    @Test
    fun rejectsMissingOrInvalidImageBoundsBeforeDecodingPixels() {
        assertFailsWith<IllegalArgumentException> { wallpaperSampleSize(0, 200) }
        assertFailsWith<IllegalArgumentException> { wallpaperSampleSize(100, -1) }
    }
}
