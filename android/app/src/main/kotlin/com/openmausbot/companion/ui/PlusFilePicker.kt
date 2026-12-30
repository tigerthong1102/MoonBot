package com.openmausbot.companion.ui

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.exifinterface.media.ExifInterface
import com.openmausbot.companion.core.AttachmentPolicy
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.MobilePlus
import com.openmausbot.companion.core.PendingMessageAttachment
import com.openmausbot.companion.core.PlusAttachments
import com.openmausbot.companion.sharing.ShareItemLoader
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.*

private fun photo(resolver: ContentResolver, uri: Uri, index: Int, count: Int): PendingMessageAttachment {
    require(uri.scheme == ContentResolver.SCHEME_CONTENT)
    val raw = AttachmentImport.readBounded(resolver, uri, AttachmentPolicy.MAXIMUM_IMAGE_BYTES)
        ?: throw MobileTextImport.Rejected(MobileTextImport.Problem.TOO_LARGE)
    return normalizedPlusPhoto(raw, index, count)
}

internal fun normalizedPlusPhoto(raw: ByteArray, index: Int, count: Int): PendingMessageAttachment {
    if (raw.size > AttachmentPolicy.MAXIMUM_IMAGE_BYTES) throw MobileTextImport.Rejected(MobileTextImport.Problem.TOO_LARGE)
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(raw, 0, raw.size, bounds)
    require(bounds.outWidth > 0 && bounds.outHeight > 0)
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) > PlusAttachments.MAX_PIXELS.toLong() * sample) sample *= 2
    val decoded = requireNotNull(BitmapFactory.decodeByteArray(raw, 0, raw.size, BitmapFactory.Options().apply { inSampleSize = sample }))
    val orientation = runCatching {
        ExifInterface(raw.inputStream()).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
    }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)
    val bitmap = ShareItemLoader.oriented(decoded, orientation)
    if (bitmap !== decoded) decoded.recycle()
    try {
        require(maxOf(bitmap.width, bitmap.height) <= PlusAttachments.MAX_PIXELS)
        for (quality in listOf(88, 75, 60, 45, 30)) {
            val out = ByteArrayOutputStream()
            check(bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out))
            if (out.size() <= PlusAttachments.MAX_IMAGE_BYTES) return PendingMessageAttachment(
                data = out.toByteArray(), mime = "image/jpeg", name = AttachmentImportRules.photoName(index, count, "jpg"),
                kind = PendingMessageAttachment.Kind.IMAGE,
            )
        }
        throw MobileTextImport.Rejected(MobileTextImport.Problem.TOO_LARGE)
    } finally { bitmap.recycle() }
}

private fun document(resolver: ContentResolver, uri: Uri): PendingMessageAttachment {
    val text = MobileTextImport.read(resolver, uri)
    return PendingMessageAttachment(name = AttachmentImport.pickedName(resolver, uri), mime = "text/plain", data = text.toByteArray(),
        kind = PendingMessageAttachment.Kind.FILE)
}

/** Keep the launcher's owner across the system picker's pause, never across an account change. */
internal class PlusFilePicker {
    var owner by mutableStateOf<Pair<PlusDraft, MobilePlus>?>(null)
    lateinit var launch: (PlusDraft, MobilePlus, Boolean) -> Unit
    lateinit var pdf: (PlusDraft, MobilePlus) -> Unit
}

@Composable
internal fun rememberPlusFiles(session: Session, connectionId: String): PlusFilePicker {
    val picker = remember { PlusFilePicker() }
    val resolver = LocalContext.current.contentResolver
    val scope = rememberCoroutineScope()
    fun attach(target: Pair<PlusDraft, MobilePlus>, read: suspend () -> List<PendingMessageAttachment>) {
        val (draft, grant) = target
        if (draft.importing || draft.unconfirmed || !draft.matches(session, grant)) return
        draft.importing = true
        draft.importTooLarge = false
        scope.launch {
            try {
                val before = draft.files
                val updated = before + withContext(Dispatchers.IO) { read() }
                // Keep a valid but over-budget selection editable. Sending rechecks the whole batch.
                require(PlusAttachments.status(grant, updated) != PlusAttachments.Status.INVALID && draft.files === before)
                draft.files = updated
                draft.importFailed = false
            } catch (e: CancellationException) { throw e }
            catch (error: Exception) {
                draft.importTooLarge = (error as? MobileTextImport.Rejected)?.problem == MobileTextImport.Problem.TOO_LARGE
                draft.importFailed = true
            }
            finally { draft.importing = false }
        }
    }
    fun finish(uris: List<Uri>, photos: Boolean) {
        val target = picker.owner ?: return
        picker.owner = null
        if (uris.isEmpty()) return
        attach(target) {
            require(uris.size <= PlusAttachments.MAX_ITEMS)
            uris.mapIndexed { index, uri ->
                currentCoroutineContext().ensureActive()
                if (photos) photo(resolver, uri, index, uris.size) else document(resolver, uri)
            }
        }
    }
    var page by remember { mutableStateOf<Pair<Pair<PlusDraft, MobilePlus>, Uri>?>(null) }
    val preview = rememberPdfImport(
        guard = { session.mobileDraftGuard(connectionId) },
        onPicked = { uri ->
            val target = picker.owner
            page = if (target != null && uri?.scheme == ContentResolver.SCHEME_CONTENT) target to uri else null
            picker.owner = null
        },
        append = { text ->
            page?.let { (target, uri) ->
                attach(target) {
                    listOf(PendingMessageAttachment(name = AttachmentImport.pickedName(resolver, uri), mime = "text/plain",
                        data = text.toByteArray(), kind = PendingMessageAttachment.Kind.FILE))
                }
            }
            page = null
        },
    )
    picker.pdf = { draft, grant ->
        if (picker.owner == null && grant.attachments && !draft.importing) {
            picker.owner = draft to grant
            preview()
        }
    }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(PlusAttachments.MAX_ITEMS)) {
        finish(it, true)
    }
    val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { finish(it, false) }
    picker.launch = { draft, grant, image ->
        if (picker.owner == null && !draft.importing && (if (image) grant.images else grant.attachments)) {
            picker.owner = draft to grant
            try {
                if (image) photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                else files.launch(MobileTextImport.mimeTypes.toTypedArray())
            } catch (_: Exception) {
                picker.owner = null
                draft.importTooLarge = false
                draft.importFailed = true
            }
        }
    }
    return picker
}
