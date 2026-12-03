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
import android.os.SharedMemory
import android.system.Os
import android.system.OsConstants
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import kotlin.math.roundToInt

internal const val PDF_SIDE = 640
internal const val PDF_PAGES = 64
internal const val PDF_TEXT = 8192
private const val MAX_FILE = 4 * 1024 * 1024

@TargetApi(35)
class PdfPreviewService : Service() {
    private val executor = ThreadPoolExecutor(1,1,0,TimeUnit.SECONDS,ArrayBlockingQueue(1))
    private val watchdog = Executors.newSingleThreadScheduledExecutor()
    private var renderer: PdfRenderer? = null
    private var client: IPdfPage? = null

    private fun terminate() {
        if (Process.isIsolated()) Process.killProcess(Process.myPid())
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
                val text = StringBuilder()
                var clipped = false
                for (part in page.textContents) {
                    val available = PDF_TEXT - text.length
                    if (available <= 1) { clipped = true; break }
                    if (text.isNotEmpty()) text.append('\n')
                    val limit = PDF_TEXT - text.length
                    text.append(part.text, 0, minOf(limit, part.text.length))
                    if (part.text.length > limit) { clipped = true; break }
                }
                if (clipped && text.lastOrNull()?.isHighSurrogate() == true) text.setLength(text.length - 1)
                SharedMemory.create("pdf-page", bitmap.byteCount).use { pixels ->
                    val buffer = pixels.mapReadWrite()
                    try { bitmap.copyPixelsToBuffer(buffer) } finally { SharedMemory.unmap(buffer) }
                    check(pixels.setProtect(OsConstants.PROT_READ))
                    client?.ready(index,count,w,h,pixels,text.toString(),clipped)
                }
            } finally { bitmap.recycle() }
        }
    }

    private val api = object : IPdfWorker.Stub() {
        override fun open(source: ParcelFileDescriptor, listener: IPdfPage) = runOperation {
            require(renderer == null)
            client = listener
            renderer = PdfRenderer(snapshot(source))
            render(0)
        }
        override fun page(index: Int,zoom: Int,column: Int,row: Int,listener: IPdfPage) = runOperation {
            client = listener
            render(index,zoom,column,row)
        }
        override fun cancel() = terminate()
    }
    override fun onBind(intent: Intent) = if (Process.isIsolated()) api else null
    override fun onUnbind(intent: Intent): Boolean { terminate(); return false }
}
