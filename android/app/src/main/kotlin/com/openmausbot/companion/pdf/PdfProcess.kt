package com.openmausbot.companion.pdf

import android.content.Context
import android.os.Build
import android.os.Process

// API 26-27 do not expose Process.isIsolated(). The package's installed UID
// differs from the UID assigned to an isolated service process.
internal fun isPdfSandboxProcess(context: Context): Boolean =
    if (Build.VERSION.SDK_INT >= 28) Process.isIsolated()
    else Process.myUid() != context.applicationInfo.uid
