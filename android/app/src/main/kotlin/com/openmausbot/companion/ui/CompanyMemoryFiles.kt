package com.openmausbot.companion.ui

import android.app.Activity
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.openmausbot.companion.core.MemoryAttachment
import com.openmausbot.companion.core.MemoryFile
import com.openmausbot.companion.core.MemoryItem
import com.openmausbot.companion.storage.PhoneTwinSensitive
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream

internal class CompanyFileRequest(
    val scope: String,
    val company: String,
    val key: String,
    val revision: Long,
    val exporting: Boolean,
) {
    var uri: Uri? = null
    var failed = false
}

internal class CompanyFilePicker {
    private var pending: CompanyFileRequest? = null
    var generation by mutableIntStateOf(0)
        private set
    var returned by mutableStateOf<CompanyFileRequest?>(null)
        private set

    fun begin(scope: String, company: String, item: MemoryItem, exporting: Boolean): Boolean {
        if (pending != null || returned != null) return false
        pending = CompanyFileRequest(scope, company, item.key, item.revision, exporting)
        return true
    }

    fun finish(uri: Uri?, failed: Boolean = false) {
        val request = pending ?: return
        pending = null
        request.uri = uri
        request.failed = failed
        returned = request
    }

    fun clear() {
        // A result for an abandoned request must never complete a later one, even for the same company.
        if (pending != null) generation++
        pending = null
        returned = null
    }
}

internal typealias CompanyFileLauncher = (String, MemoryItem, Boolean) -> Unit

@Composable
internal fun rememberCompanyFileLauncher(draft: CompanyDraftBuffer): CompanyFileLauncher {
    val picker = draft.files
    val owner = draft.scopeKey
    val generation = picker.generation
    val activity = LocalActivity.current
    DisposableEffect(picker, generation, activity) {
        onDispose {
            if (activity?.isChangingConfigurations != true && picker.generation == generation) picker.clear()
        }
    }
    fun current() = owner == draft.scopeKey && generation == picker.generation
    val launcher = key(draft, owner, generation) {
        rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
            if (current()) picker.finish(if (it.resultCode == Activity.RESULT_OK) it.data?.data else null)
        }
    }
    return launch@{ id, item, exporting ->
        if (owner == null || !current()) return@launch
        val intent = if (exporting) {
            val file = item.file ?: return@launch
            Intent(Intent.ACTION_CREATE_DOCUMENT).setType(file.type).putExtra(Intent.EXTRA_TITLE, file.name)
        } else {
            val images = arrayOf("image/jpeg", "image/png", "image/webp")
            val types = if (item.kind == "image") images else images + arrayOf(
                "text/plain", "text/markdown", "text/x-markdown", "application/pdf", "application/octet-stream")
            Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, types)
        }
        if (picker.begin(owner, id, item, exporting)) {
            try {
                launcher.launch(intent.addCategory(Intent.CATEGORY_OPENABLE))
            } catch (_: Exception) {
                picker.finish(null, failed = true)
            }
        }
    }
}

private fun Context.documentResolver(uri: Uri): ContentResolver {
    require(uri.scheme == ContentResolver.SCHEME_CONTENT && !uri.authority.isNullOrBlank())
    require(uri.authority?.substringAfterLast('@') != "$packageName.transcripts")
    return contentResolver
}

internal suspend fun Context.readCompanyAttachment(uri: Uri): MemoryAttachment = withContext(Dispatchers.IO) {
    val resolver = documentResolver(uri)
    val name = requireNotNull(resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
        if (it.moveToFirst()) it.getString(it.getColumnIndexOrThrow(OpenableColumns.DISPLAY_NAME)) else null
    })
    val type = requireNotNull(MemoryFile.typeFor(name))
    require(name.length <= 160 && !PhoneTwinSensitive.blocks(name))
    val bytes = requireNotNull(resolver.openInputStream(uri)).use { stream ->
        val output = ByteArrayOutputStream()
        val chunk = ByteArray(8192)
        while (true) {
            currentCoroutineContext().ensureActive()
            val count = stream.read(chunk)
            if (count == -1) break
            require(count > 0 && output.size() + count <= MemoryFile.MAX_BYTES)
            output.write(chunk, 0, count)
        }
        output.toByteArray()
    }
    MemoryAttachment(MemoryFile(name, type, bytes.size), bytes)
}

internal suspend fun Context.writeCompanyAttachment(uri: Uri, file: MemoryAttachment) = withContext(Dispatchers.IO) {
    requireNotNull(documentResolver(uri).openOutputStream(uri, "wt")).use {
        currentCoroutineContext().ensureActive()
        file.writeTo(it)
    }
}
