package com.openmausbot.companion.ui

import android.content.ContentResolver
import android.net.Uri
import android.os.CancellationSignal
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import java.io.Closeable
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

internal class MobileTextImportModel(
    private val timeoutMillis: Long = 15_000,
    private val workerFinished: () -> Unit = {},
) : ViewModel() {
    data class Pending(val destination: List<String>, val result: Result<String>? = null)

    var pending by mutableStateOf<Pending?>(null)
        private set
    private var job: Job? = null
    private val locks = mutableSetOf<ChatDraftHolder.Attachments>()

    fun start(destination: List<String>, resolver: ContentResolver, uri: Uri, lock: ChatDraftHolder.Attachments) {
        discard()
        pending = Pending(destination)
        bindLock(lock)
        job = viewModelScope.launch {
            val result = withTimeoutOrNull(timeoutMillis) { read(resolver, uri) }
                ?: Result.failure(MobileTextImport.Rejected(MobileTextImport.Problem.UNREADABLE))
            if (pending?.destination == destination) pending = Pending(destination, result)
        }
    }

    fun bindLock(lock: ChatDraftHolder.Attachments) {
        locks.add(lock)
        lock.preparing.value = true
    }

    fun discard() {
        pending = null
        locks.forEach { it.preparing.value = false }
        locks.clear()
        job?.cancel()
        job = null
    }

    private suspend fun read(resolver: ContentResolver, uri: Uri): Result<String> =
        suspendCancellableCoroutine { continuation ->
            try {
                val workers = workersFor(uri.authority.orEmpty())
                val signal = CancellationSignal()
                val lease = ReadLease()
                val future = workers.read.submit {
                    val result = try {
                        Result.success(MobileTextImport.read(resolver, uri, signal, lease::attach))
                    } catch (error: Exception) {
                        if (error is CancellationException) throw error
                        Result.failure(error)
                    }
                    if (continuation.isActive) continuation.resume(result)
                    workerFinished()
                }
                continuation.invokeOnCancellation {
                    val stream = lease.markCancelled()
                    future.cancel(true)
                    workers.read.remove(future as Runnable)
                    runCatching { workers.cancel.execute { signal.cancel() } }
                    if (stream != null) runCatching { workers.close.execute { runCatching { stream.close() } } }
                }
            } catch (error: java.util.concurrent.RejectedExecutionException) {
                continuation.resume(Result.failure(error))
            }
        }

    private class ReadLease {
        private var cancelled = false
        private var stream: Closeable? = null

        @Synchronized
        fun attach(value: Closeable) {
            if (cancelled) value.close() else stream = value
        }

        @Synchronized
        fun markCancelled(): Closeable? {
            cancelled = true
            return stream.also { stream = null }
        }
    }

    private class AuthorityWorkers {
        val read = pool("mobile-text-import")
        val cancel = pool("mobile-text-cancel")
        val close = pool("mobile-text-close")
        val idle: Boolean get() = listOf(read, cancel, close).all { it.activeCount == 0 && it.queue.isEmpty() }
        fun shutdown() = listOf(read, cancel, close).forEach { it.shutdown() }
    }

    private companion object {
        val authorities = mutableMapOf<String, AuthorityWorkers>()

        fun pool(name: String) = ThreadPoolExecutor(2, 2, 30, TimeUnit.SECONDS, ArrayBlockingQueue(2), { task ->
            Thread(task, name).apply { isDaemon = true }
        }).apply { allowCoreThreadTimeOut(true) }

        @Synchronized
        fun workersFor(authority: String): AuthorityWorkers {
            authorities[authority]?.let { return it }
            authorities.entries.removeAll { (_, worker) ->
                if (worker.idle) {
                    worker.shutdown()
                    true
                } else false
            }
            if (authorities.size >= 16) throw java.util.concurrent.RejectedExecutionException()
            return AuthorityWorkers().also { authorities[authority] = it }
        }
    }
}
