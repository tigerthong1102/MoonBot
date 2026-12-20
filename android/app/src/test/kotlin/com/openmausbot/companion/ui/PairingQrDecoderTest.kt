package com.openmausbot.companion.ui

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import java.nio.ByteBuffer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class PairingQrDecoderTest {
    @Test
    fun paddedCameraRowsAndEverySensorOrientationKeepPairingTextIntact() {
        val decoder = PairingQrDecoder()
        val text = "https://pairing.example.invalid/pair#code=TEST-1234&route=%2Fteam%2B1"
        val matrix = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 280, 280)
        val width = 416
        val height = 320
        val stride = width + 32
        val start = 11
        repeat(4) {
            val frame = ByteBuffer.allocateDirect(start + (height - 1) * stride + width)
            for (row in 0 until height) {
                for (column in 0 until width) {
                    val dark = column in 54..333 && row in 16..295 && matrix[column - 54, row - 16]
                    frame.put(start + row * stride + column, (if (dark) 40 else 201).toByte())
                }
            }
            frame.position(start)
            val view = frame.asReadOnlyBuffer()
            assertEquals(text, decoder.decode(view, width, height, stride, 1))
            assertEquals(start, view.position())
            matrix.rotate90()
        }
    }

    @Test
    fun blankTruncatedOrInvalidLumaCannotPrefillAnything() {
        val decoder = PairingQrDecoder()
        val empty = ByteBuffer.allocate(64 * 64)
        assertNull(decoder.decode(empty, 64, 64, 64, 1))
        assertNull(decoder.decode(empty, 64, 64, 66, 1))
        assertNull(decoder.decode(empty, 64, 64, 63, 1))
        assertNull(decoder.decode(empty, 64, 64, 64, 2))
        assertNull(decoder.decode(empty, 0, 0, 0, 1))
    }
}
