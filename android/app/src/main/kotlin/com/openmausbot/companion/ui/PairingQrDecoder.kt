package com.openmausbot.companion.ui

import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.nio.ByteBuffer

/** Confined to the camera's single analysis executor. */
internal class PairingQrDecoder {
    private val reader = QRCodeReader()
    private val hints = mapOf(DecodeHintType.TRY_HARDER to true)
    private var pixels = ByteArray(0)

    fun decode(plane: ByteBuffer, width: Int, height: Int, rowStride: Int, pixelStride: Int): String? {
        if (width <= 0 || height <= 0 || rowStride < width || pixelStride != 1) return null
        if ((height - 1L) * rowStride + width > plane.remaining()) return null
        if (pixels.size < width * height) pixels = ByteArray(width * height)
        val src = plane.slice()
        for (row in 0 until height) {
            src.position(row * rowStride)
            src.get(pixels, row * width, width)
        }
        val y = PlanarYUVLuminanceSource(pixels, width, height, 0, 0, width, height, false)
        return try {
            reader.decode(BinaryBitmap(HybridBinarizer(y)), hints).text
        } catch (_: ReaderException) {
            null
        } finally {
            reader.reset()
        }
    }
}
