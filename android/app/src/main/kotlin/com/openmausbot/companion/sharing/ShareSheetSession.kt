// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.sharing

import com.openmausbot.companion.core.MobileChatSharing
import com.openmausbot.companion.ui.SharePolicy
import com.openmausbot.companion.ui.ShareText

class ShareSheetSession(
    val generation: Long,
) {
    var bootstrapped: Boolean = false
    var phase: ShareSheetPhase = ShareSheetPhase.LOADING
    var instruction: String = ""
    var errorMessage: ShareText? = null
    var preview: SharePolicy.SharePreview = SharePolicy.SharePreview()
    var items: LoadedShareItems? = null
    var pendingDelivery: SharePreparedDelivery? = null
    var consent: MobileChatSharing.ShareConsent? = null
    var computers: List<SharePolicy.ShareComputer> = emptyList()
    var destinations: List<SharePolicy.ShareDestination> = emptyList()
    var selectedComputerId: String? = null
    var selectedDestinationId: String? = null
    var rememberedDestinationId: String? = null
}

enum class ShareSheetPhase { LOADING, READY, SENDING, SENT, FAILED }

data class SharePreparedDelivery(
    val text: String,
    val destination: SharePolicy.ShareDestination,
    val sendId: String,
)
