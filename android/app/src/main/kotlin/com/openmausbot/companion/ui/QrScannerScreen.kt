// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import android.util.Log
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import com.openmausbot.companion.R
import java.util.concurrent.Executors
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterNotNull

// QR codes and deep links may prefill a destination but cannot silently authorize it.
@Composable
fun QrScannerScreen(onCancel: () -> Unit, validate: (String) -> String?) {
    val environment = LocalCompanion.current
    val access by environment.camera.access.collectAsState()
    var validationError by remember { mutableStateOf<String?>(null) }
    var cameraFailure by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) { environment.camera.ensure() }

    ScannerLayout(
        access = access,
        cameraFailure = cameraFailure,
        onCancel = onCancel,
        openSettings = environment.openAppSettings,
    ) {
        ScannerSurface(
            validate = validate,
            validationError = validationError,
            onValidationError = { validationError = it },
            onCameraFailure = { cameraFailure = true },
        )
    }
}

@Composable
internal fun ScannerLayout(
    access: CameraAccess,
    cameraFailure: Boolean,
    onCancel: () -> Unit,
    openSettings: () -> Unit,
    preview: @Composable () -> Unit,
) {
    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(onClick = onCancel) {
                Text(stringResource(R.string.ui_cancel))
            }
            Text(
                text = stringResource(R.string.ui_scan_qr_code),
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.weight(1f),
                textAlign = TextAlign.Start,
            )
        }
        if (access == CameraAccess.GRANTED && !cameraFailure) {
            preview()
        } else {
            val (title, description) = when {
                cameraFailure -> R.string.ui_scanner_unavailable to R.string.pairing_camera_failed
                access == CameraAccess.DENIED -> R.string.ui_camera_access_needed to R.string.pairing_camera_denied
                else -> R.string.ui_requesting_camera_access to R.string.ui_allow_camera_access_to_scan_the_pairing_qr_code_shown_by_startup
            }
            key(title) {
                EmptyState(
                    title = stringResource(title),
                    description = stringResource(description),
                    contentPadding = 24.dp,
                    modifier = Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()),
                ) {
                    if (access == CameraAccess.DENIED && !cameraFailure) {
                        Button(onClick = openSettings) { Text(stringResource(R.string.ui_open_settings)) }
                    }
                }
            }
        }
    }
}

@Composable
private fun ScannerSurface(
    validate: (String) -> String?,
    validationError: String?,
    onValidationError: (String?) -> Unit,
    onCameraFailure: () -> Unit,
) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val latched = remember { MutableStateFlow<String?>(null) }
    val analysisExecutor = remember { Executors.newSingleThreadExecutor() }
    val currentValidate by rememberUpdatedState(validate)
    val cameraLifecycle = remember { CameraLifecycle() }

    LaunchedEffect(latched) {
        latched.filterNotNull().collect { payload ->
            val problem = currentValidate(payload)
            if (problem == null) return@collect
            onValidationError(problem)
            delay(800)
            latched.value = null
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            cameraLifecycle.release()
            analysisExecutor.shutdown()
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { viewContext ->
                val previewView = PreviewView(viewContext)
                val providerFuture = ProcessCameraProvider.getInstance(viewContext)
                providerFuture.addListener(
                    {
                        try {
                            val provider = providerFuture.get()
                            val started = cameraLifecycle.startAnalyzing(
                                createAnalyzer = {
                                    QrCodeAnalyzer { payload ->
                                        latched.compareAndSet(null, payload)
                                    }
                                },
                                releaseAnalyzer = { analyzer ->
                                    runCatching { provider.unbindAll() }
                                    analyzer.close()
                                },
                                bind = { analyzer ->
                                    bindCamera(
                                        provider = provider,
                                        lifecycleOwner = lifecycleOwner,
                                        previewView = previewView,
                                        executor = analysisExecutor,
                                        analyzer = analyzer,
                                    )
                                },
                                onFailure = { error ->
                                    Log.w("PairingScanner", "could not bind the camera", error)
                                },
                            )
                            if (!started) onCameraFailure()
                        } catch (error: Exception) {
                            Log.w("PairingScanner", "camera unavailable", error)
                            onCameraFailure()
                        }
                    },
                    ContextCompat.getMainExecutor(viewContext),
                )
                previewView
            },
        )

        Text(
            text = validationError ?: stringResource(R.string.ui_point_the_camera_at_the_qr_code_on_your_computer),
            fontSize = 15.sp,
            fontWeight = FontWeight.Medium,
            textAlign = TextAlign.Center,
            color = if (validationError == null) {
                MaterialTheme.colorScheme.onSurface
            } else {
                MaterialTheme.colorScheme.error
            },
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(16.dp)
                .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(18.dp))
                .padding(horizontal = 18.dp, vertical = 14.dp),
        )
    }
}

internal class CameraLifecycle {
    private var pendingRelease: (() -> Unit)? = null
    private var released = false

    fun bound(release: () -> Unit) {
        if (released) {
            release()
            return
        }
        pendingRelease?.invoke()
        pendingRelease = release
    }

    fun release() {
        released = true
        val pending = pendingRelease
        pendingRelease = null
        pending?.invoke()
    }
}

internal fun <A> CameraLifecycle.startAnalyzing(
    createAnalyzer: () -> A,
    releaseAnalyzer: (A) -> Unit,
    bind: (A) -> Unit,
    onFailure: (Exception) -> Unit = {},
): Boolean {
    val analyzer = createAnalyzer()
    bound { releaseAnalyzer(analyzer) }
    return try {
        bind(analyzer)
        true
    } catch (error: Exception) {
        release()
        onFailure(error)
        false
    }
}

private fun bindCamera(
    provider: ProcessCameraProvider,
    lifecycleOwner: LifecycleOwner,
    previewView: PreviewView,
    executor: java.util.concurrent.Executor,
    analyzer: ImageAnalysis.Analyzer,
) {
    val preview = Preview.Builder().build().apply {
        surfaceProvider = previewView.surfaceProvider
    }
    val analysis = ImageAnalysis.Builder()
        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
        .build()
    analysis.setAnalyzer(executor, analyzer)
    provider.unbindAll()
    provider.bindToLifecycle(
        lifecycleOwner,
        CameraSelector.DEFAULT_BACK_CAMERA,
        preview,
        analysis,
    )
}

private class QrCodeAnalyzer(private val onPayload: (String) -> Unit) : ImageAnalysis.Analyzer {
    private val scanner = BarcodeScanning.getClient(
        BarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .build(),
    )

    fun close() {
        runCatching { scanner.close() }
    }

    @androidx.annotation.OptIn(ExperimentalGetImage::class)
    override fun analyze(image: ImageProxy) {
        val frame = image.image
        if (frame == null) {
            image.close()
            return
        }
        scanner.process(InputImage.fromMediaImage(frame, image.imageInfo.rotationDegrees))
            .addOnSuccessListener { codes ->
                codes.firstNotNullOfOrNull { it.rawValue }?.let(onPayload)
            }
            .addOnCompleteListener { image.close() }
    }
}
