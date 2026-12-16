// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import android.content.res.Resources
import com.openmausbot.companion.R

import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

object SettingsPolicy {
    const val NOTIFICATIONS_FOOTER =
        "While StartupBot is connected, you can get alerts for approval requests and " +
            "completed tasks. If you switch apps briefly, you may get missed alerts when you " +
            "return. Turn on “Background connection” for alerts while using other apps."

    const val WORKSPACE_FOOTER =
        "You can manage routine schedules and voice settings here. On your computer, you can " +
            "revoke device access and manage AI model API keys, webhook secrets, pairing " +
            "permissions, the local VM and agent execution policies."

    const val UNPAIR_FOOTER =
        "This removes the pairing from this phone only. To revoke access, open StartupBot " +
            "on your computer, go to Settings → Devices, and remove this phone."

    const val NOT_HERE =
        "Use your computer to manage AI model API keys, pairing permissions and the local VM."

    const val UNPAIR_CONFIRM_TITLE = "Unpair this phone?"
    const val UNPAIR_CONFIRM_MESSAGE = "You'll need a new pairing code to connect again."

    const val EDIT_ADDRESS_MESSAGE =
        "On your computer, select “Connect your phone” in the account menu. If an address " +
            "appears next to the QR code, enter it here. Your devices stay paired."

    fun statusText(resources: Resources, status: Session.Status): String = when (status) {
        Session.Status.Live -> resources.getString(R.string.ui_connected)
        Session.Status.Connecting -> resources.getString(R.string.ui_connecting)
        Session.Status.Unpaired -> resources.getString(R.string.settings_not_paired)
        Session.Status.Unauthorized -> resources.getString(R.string.settings_unpaired_on_the_computer)
        is Session.Status.Offline -> status.message
    }

    fun addressText(connection: Connection?): String =
        connection?.displayAddress ?: "—"
}

object AddressEdit {
    const val INVALID =
        "Enter a secure https:// address, 192.168.1.42:8810, or a name like " +
            "macbook.tail1234.ts.net."

    fun isValid(text: String): Boolean = Connection.parse(text) != null
}

enum class NotificationAccess {
    GRANTED,

    ASKABLE,

    BLOCKED,
}

/** Notification runtime permission exists on API 33+. App notifications can still be disabled in system settings, and shouldShowRequestPermissionRationale is false both before the first prompt and after permanent denial. */
class NotificationPermissionController(
    private val isGranted: () -> Boolean,
    /** False below API 33, where there is no runtime permission to ask for. */
    private val canRequest: () -> Boolean,
    private val shouldShowRationale: () -> Boolean,
    private val hasAskedBefore: () -> Boolean,
    private val request: () -> Unit,
    private val openSettings: () -> Unit,
) {
    private val _access = MutableStateFlow(read())
    val access: StateFlow<NotificationAccess> = _access.asStateFlow()

    fun act() {
        val current = read()
        _access.value = current
        when (current) {
            NotificationAccess.GRANTED -> Unit
            NotificationAccess.BLOCKED -> openSettings()
            NotificationAccess.ASKABLE -> request()
        }
    }

    fun onResult(granted: Boolean) {
        _access.value = read(grantedOverride = granted)
    }

    fun refresh() {
        _access.value = read()
    }

    private fun read(grantedOverride: Boolean? = null): NotificationAccess {
        val granted = grantedOverride?.let { it && isGranted() } ?: isGranted()
        return when {
            granted -> NotificationAccess.GRANTED
            !canRequest() -> NotificationAccess.BLOCKED
            shouldShowRationale() -> NotificationAccess.ASKABLE
            hasAskedBefore() -> NotificationAccess.BLOCKED
            else -> NotificationAccess.ASKABLE
        }
    }

    companion object {
        fun statusText(resources: Resources, access: NotificationAccess): String = when (access) {
            NotificationAccess.GRANTED -> resources.getString(R.string.settings_allowed)
            NotificationAccess.ASKABLE -> resources.getString(R.string.settings_not_allowed)
            NotificationAccess.BLOCKED -> resources.getString(R.string.settings_turned_off_in_system_settings)
        }

        fun buttonText(resources: Resources, access: NotificationAccess): String = when (access) {
            NotificationAccess.GRANTED -> resources.getString(R.string.settings_notifications_are_on)
            NotificationAccess.ASKABLE -> resources.getString(R.string.ui_onboardingcopy_notifications_enable)
            NotificationAccess.BLOCKED -> resources.getString(R.string.settings_open_notification_settings)
        }

        fun buttonEnabled(access: NotificationAccess): Boolean =
            access != NotificationAccess.GRANTED
    }
}
