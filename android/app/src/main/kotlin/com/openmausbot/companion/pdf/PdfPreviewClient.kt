package com.openmausbot.companion.pdf

import android.annotation.TargetApi
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.graphics.Bitmap
import android.net.Uri
import android.os.CancellationSignal
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SharedMemory
import java.util.UUID
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

internal data class PdfPagePreview(val index: Int,val count: Int,val image: Bitmap,val text: String,val clipped: Boolean)

@TargetApi(35)
internal class PdfPreviewClient(
    private val context: Context,
    private val uri: Uri,
    private val deliver: (PdfPagePreview?) -> Unit,
) : ServiceConnection {
    private val main = Handler(Looper.getMainLooper())
    private val signal = CancellationSignal()
    private var api: IPdfWorker? = null
    private var bound = false
    private var closed = false
    private var expected = 0
    private val timeout = Runnable { fail() }

    private fun fail() {
        if (!closed) { close(); deliver(null) }
    }
    private val result = object : IPdfPage.Stub() {
        override fun failed() { main.post(::fail) }
        override fun ready(index: Int,count: Int,width: Int,height: Int,pixels: SharedMemory,text: String,clipped: Boolean) {
            val preview = try {
                pixels.use {
                    require(count in 1..PDF_PAGES && index in 0 until count && width in 1..PDF_SIDE && height in 1..PDF_SIDE)
                    require(text.length <= PDF_TEXT && pixels.size == width * height * 4)
                    val image = Bitmap.createBitmap(width,height,Bitmap.Config.ARGB_8888)
                    val data = pixels.mapReadOnly()
                    try { image.copyPixelsFromBuffer(data) } finally { SharedMemory.unmap(data) }
                    PdfPagePreview(index,count,image,text,clipped)
                }
            } catch (_: Exception) { null }
            main.post {
                if (closed) return@post
                if (preview == null || expected != preview.index) { fail(); return@post }
                main.removeCallbacks(timeout)
                deliver(preview)
            }
        }
    }

    fun start() {
        try {
            require(uri.scheme == "content")
            bound = context.bindIsolatedService(Intent(context,PdfPreviewService::class.java),Context.BIND_AUTO_CREATE,
                UUID.randomUUID().toString(),context.mainExecutor,this)
            if (bound) main.postDelayed(timeout, 9000) else fail()
        } catch (_: Exception) { fail() }
    }

    override fun onServiceConnected(name: ComponentName,binder: IBinder) {
        if (closed) return
        val worker = IPdfWorker.Stub.asInterface(binder)
        api = worker
        try {
            opener.execute {
                try {
                    context.contentResolver.openFileDescriptor(uri,"r",signal)?.use {
                        if (!signal.isCanceled) worker.open(it,result)
                    } ?: error("Missing PDF descriptor")
                } catch (_: Exception) { main.post(::fail) }
            }
        } catch (_: Exception) { fail() }
    }
    override fun onServiceDisconnected(name: ComponentName) = fail()
    override fun onBindingDied(name: ComponentName) = fail()
    override fun onNullBinding(name: ComponentName) = fail()

    fun page(index: Int) {
        if (closed) return
        expected = index
        main.postDelayed(timeout, 7000)
        try { requireNotNull(api).page(index) } catch (_: Exception) { fail() }
    }
    fun close() {
        if (closed) return
        closed = true
        main.removeCallbacks(timeout)
        try { api?.cancel() } catch (_: Exception) { }
        if (bound) { context.unbindService(this); bound=false }
        // Content providers can block even on cancellation IPC. Keep it off the UI thread.
        try { canceller.execute { signal.cancel() } } catch (_: java.util.concurrent.RejectedExecutionException) { }
    }

    private companion object {
        val opener = ThreadPoolExecutor(0,1,30,TimeUnit.SECONDS,SynchronousQueue())
        val canceller = ThreadPoolExecutor(0,1,30,TimeUnit.SECONDS,SynchronousQueue())
    }
}
