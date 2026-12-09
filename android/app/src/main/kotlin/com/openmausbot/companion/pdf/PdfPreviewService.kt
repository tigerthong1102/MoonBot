package com.openmausbot.companion.pdf

import android.annotation.TargetApi
import android.app.Service
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Matrix
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.os.Process
import android.system.Os
import android.system.OsConstants
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.io.ByteArrayOutputStream
import io.legere.pdfiumandroid.PdfDocument
import io.legere.pdfiumandroid.PdfiumCore
import android.os.Build
import android.os.IBinder
import java.nio.ByteBuffer
import kotlin.math.roundToInt

internal const val PDF_SIDE = 640
internal const val PDF_PAGES = 64
internal const val PDF_TEXT = 8192
private const val MAX_FILE = 4 * 1024 * 1024

@TargetApi(26)
class PdfPreviewService : Service() {
    private val executor = ThreadPoolExecutor(1,1,0,TimeUnit.SECONDS,ArrayBlockingQueue(1))
    private val watchdog = Executors.newSingleThreadScheduledExecutor()
    private var renderer: PdfRenderer? = null
    private var legacyRenderer: PdfDocument? = null
    private var client: IPdfPage? = null
    @Volatile private var owner: IBinder? = null

    private fun terminate() {
        if (isPdfSandboxProcess(this)) Process.killProcess(Process.myPid())
    }

    private fun runOperation(work: () -> Unit) {
        val timer = watchdog.schedule(::terminate, 5, TimeUnit.SECONDS)
        try {
            executor.execute {
                try { work() } catch (_: Exception) { try { client?.failed() } finally { terminate() } }
                finally { timer.cancel(false) }
            }
        } catch (_: RejectedExecutionException) { terminate() }
    }

    private fun snapshot(source: ParcelFileDescriptor): ParcelFileDescriptor {
        val memory = Os.memfd_create("pdf-preview", 0)
        try {
            ParcelFileDescriptor.AutoCloseInputStream(source).use { input ->
                val chunk = ByteArray(32768)
                var total = 0
                while (true) {
                    val n = input.read(chunk)
                    if (n == -1) break
                    require(n > 0 && total + n <= MAX_FILE)
                    total += n
                    var offset = 0
                    while (offset < n) {
                        val written = Os.write(memory, chunk, offset, n - offset)
                        require(written > 0)
                        offset += written
                    }
                }
                require(total > 0)
            }
            Os.lseek(memory, 0L, OsConstants.SEEK_SET)
            return ParcelFileDescriptor.dup(memory)
        } finally { Os.close(memory) }
    }

    // The legacy renderer takes immutable in-memory bytes; never let a provider
    // change the document after the size check.
    private fun snapshotBytes(source: ParcelFileDescriptor): ByteArray {
        return ParcelFileDescriptor.AutoCloseInputStream(source).use { input ->
            val result = ByteArrayOutputStream()
            val chunk = ByteArray(32768)
            while (true) {
                val count = input.read(chunk)
                if (count == -1) break
                require(count > 0 && result.size() + count <= MAX_FILE)
                result.write(chunk, 0, count)
            }
            require(result.size() > 0)
            result.toByteArray()
        }
    }

    private fun sendBitmap(index: Int, count: Int, bitmap: Bitmap, text: PdfTextSlice) {
        val target = requireNotNull(client)
        val buffer = ByteBuffer.allocate(bitmap.byteCount)
        bitmap.copyPixelsToBuffer(buffer)
        val pipe = ParcelFileDescriptor.createPipe()
        try {
            // The receiver reads off the UI thread; the watchdog also bounds a
            // receiver that fails to drain the pipe.
            pipe[0].use { target.ready(index, count, bitmap.width, bitmap.height, it, text.text, text.clipped) }
            ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]).use { it.write(buffer.array()) }
        } finally {
            try { pipe[1].close() } catch (_: Exception) { }
        }
    }

    private fun renderLegacy(index: Int, zoom: Int = 1, column: Int = 0, row: Int = 0) {
        val pdf = requireNotNull(legacyRenderer)
        val count = pdf.getPageCount()
        require(count in 1..PDF_PAGES && index in 0 until count)
        require(zoom in listOf(1, 2, 4) && column in 0 until zoom && row in 0 until zoom)
        requireNotNull(pdf.openPage(index)).use { page ->
            val width = page.getPageWidthPoint()
            val height = page.getPageHeightPoint()
            require(width > 0 && height > 0)
            val scale = PDF_SIDE.toDouble() / maxOf(width, height)
            val w = (width * scale).roundToInt().coerceIn(1, PDF_SIDE)
            val h = (height * scale).roundToInt().coerceIn(1, PDF_SIDE)
            val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            try {
                bitmap.eraseColor(Color.WHITE)
                page.renderPageBitmap(bitmap, -w * column, -h * row, w * zoom, h * zoom)
                val text = requireNotNull(page.openTextPage()).use { textPage ->
                    val characters = textPage.textPageCountChars()
                    require(characters >= 0)
                    val content = textPage.textPageGetText(0, minOf(characters, PDF_TEXT + 1)).orEmpty()
                    clipPdfText(listOf(content), PDF_TEXT).let {
                        PdfTextSlice(it.text, it.clipped || characters > PDF_TEXT)
                    }
                }
                sendBitmap(index, count, bitmap, text)
            } finally { bitmap.recycle() }
        }
    }

    private fun render(index: Int, zoom: Int = 1, column: Int = 0, row: Int = 0) {
        val pdf = requireNotNull(renderer)
        val count = pdf.pageCount
        require(count in 1..PDF_PAGES && index in 0 until count)
        require(zoom in listOf(1,2,4) && column in 0 until zoom && row in 0 until zoom)
        pdf.openPage(index).use { page ->
            require(page.width > 0 && page.height > 0)
            val scale = PDF_SIDE.toDouble() / maxOf(page.width, page.height)
            val w = (page.width * scale).roundToInt().coerceIn(1, PDF_SIDE)
            val h = (page.height * scale).roundToInt().coerceIn(1, PDF_SIDE)
            val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            try {
                bitmap.eraseColor(Color.WHITE)
                val transform = Matrix().apply {
                    setScale(w.toFloat() * zoom / page.width, h.toFloat() * zoom / page.height)
                    postTranslate(-w.toFloat() * column, -h.toFloat() * row)
                }
                page.render(bitmap, null, transform, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                val text = clipPdfText(page.textContents.asSequence().map { it.text }.asIterable(), PDF_TEXT)
                sendBitmap(index, count, bitmap, text)
            } finally { bitmap.recycle() }
        }
    }

    private val api = object : IPdfWorker.Stub() {
        override fun open(source: ParcelFileDescriptor, token: IBinder, listener: IPdfPage) = runOperation {
            if (owner != null) {
                source.close()
                listener.failed()
                return@runOperation
            }
            owner = token
            token.linkToDeath({ terminate() }, 0)
            client = listener
            if (Build.VERSION.SDK_INT >= 35) {
                renderer = PdfRenderer(snapshot(source))
                render(0)
            } else {
                legacyRenderer = PdfiumCore(this@PdfPreviewService).newDocument(snapshotBytes(source))
                renderLegacy(0)
            }
        }
        override fun page(index: Int,zoom: Int,column: Int,row: Int,token: IBinder,listener: IPdfPage) = runOperation {
            if (owner != token) { listener.failed(); return@runOperation }
            client = listener
            if (Build.VERSION.SDK_INT >= 35) render(index,zoom,column,row)
            else renderLegacy(index,zoom,column,row)
        }
        override fun cancel(token: IBinder) { if (owner == token) terminate() }
    }
    override fun onBind(intent: Intent) = if (isPdfSandboxProcess(this)) api else null
    override fun onUnbind(intent: Intent): Boolean { terminate(); return false }
}
