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
import android.os.ParcelFileDescriptor
import android.os.Build
import android.os.Binder
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

internal data class PdfPagePreview(val index: Int,val count: Int,val image: Bitmap,val text: String?,val clipped: Boolean)

@TargetApi(26)
internal class PdfPreviewClient(
    private val context: Context,
    private val uri: Uri,
    private val deliver: (PdfPagePreview?) -> Unit,
) : ServiceConnection {
    private val main = Handler(Looper.getMainLooper())
    private val signal = CancellationSignal()
    private val owner = Binder()
    private var api: IPdfWorker? = null
    private var bound = false
    private var closed = false
    private val outstanding = AtomicReference<Any?>()
    private val timeout = Runnable { fail() }

    private fun fail() {
        if (!closed) { close(); deliver(null) }
    }
    private fun receiver(expected: Int): IPdfPage {
        val ticket = Any()
        check(outstanding.compareAndSet(null,ticket))
        return object : IPdfPage.Stub() {
            override fun failed() { if (outstanding.compareAndSet(ticket,null)) main.post(::fail) }
            override fun ready(index: Int,count: Int,width: Int,height: Int,pixels: ParcelFileDescriptor,text: String,clipped: Boolean) {
                if (!outstanding.compareAndSet(ticket,null)) { pixels.close(); return }
                val preview = try {
                    pixels.use {
                        require(index == expected && count in 1..PDF_PAGES && index in 0 until count && width in 1..PDF_SIDE && height in 1..PDF_SIDE)
                        require(text.length <= PDF_TEXT)
                        val image = Bitmap.createBitmap(width,height,Bitmap.Config.ARGB_8888)
                        val bytes = ByteArray(width * height * 4)
                        ParcelFileDescriptor.AutoCloseInputStream(pixels).use { input ->
                            var offset = 0
                            while (offset < bytes.size) {
                                val n = input.read(bytes, offset, bytes.size - offset)
                                require(n > 0)
                                offset += n
                            }
                            require(input.read() == -1)
                        }
                        image.copyPixelsFromBuffer(ByteBuffer.wrap(bytes))
                        PdfPagePreview(index,count,image,text.takeIf(::isReadablePdfText),clipped)
                    }
                } catch (_: Exception) { null }
                main.post {
                    if (closed) return@post
                    if (preview == null) { fail(); return@post }
                    main.removeCallbacks(timeout)
                    deliver(preview)
                }
            }
        }
    }

    fun start() {
        try {
            require(uri.scheme == "content")
            val intent = Intent(context,PdfPreviewService::class.java)
            bound = if (Build.VERSION.SDK_INT >= 29) context.bindIsolatedService(intent,Context.BIND_AUTO_CREATE,
                "pdf" + UUID.randomUUID().toString().replace("-",""),context.mainExecutor,this)
            else context.bindService(intent,this,Context.BIND_AUTO_CREATE)
            if (bound) main.postDelayed(timeout, 9000) else fail()
        } catch (_: Exception) { fail() }
    }

    override fun onServiceConnected(name: ComponentName,binder: IBinder) {
        if (closed) return
        val worker = IPdfWorker.Stub.asInterface(binder)
        api = worker
        val callback = receiver(0)
        try {
            opener.execute {
                try {
                    context.contentResolver.openFileDescriptor(uri,"r",signal)?.use {
                        if (!signal.isCanceled) worker.open(it,owner,callback)
                    } ?: error("Missing PDF descriptor")
                } catch (_: Exception) { main.post(::fail) }
            }
        } catch (_: Exception) { fail() }
    }
    override fun onServiceDisconnected(name: ComponentName) = fail()
    override fun onBindingDied(name: ComponentName) = fail()
    override fun onNullBinding(name: ComponentName) = fail()

    fun page(index: Int, zoom: Int, column: Int, row: Int) {
        if (closed) return
        main.postDelayed(timeout, 7000)
        try { requireNotNull(api).page(index, zoom, column, row,owner,receiver(index)) } catch (_: Exception) { fail() }
    }
    fun close() {
        if (closed) return
        closed = true
        outstanding.set(null)
        main.removeCallbacks(timeout)
        try { api?.cancel(owner) } catch (_: Exception) { }
        if (bound) { context.unbindService(this); bound=false }
        // Content providers can block even on cancellation IPC. Keep it off the UI thread.
        try { canceller.execute { signal.cancel() } } catch (_: java.util.concurrent.RejectedExecutionException) { }
    }

    private companion object {
        val opener = ThreadPoolExecutor(0,1,30,TimeUnit.SECONDS,SynchronousQueue())
        val canceller = ThreadPoolExecutor(0,1,30,TimeUnit.SECONDS,SynchronousQueue())
    }
}
