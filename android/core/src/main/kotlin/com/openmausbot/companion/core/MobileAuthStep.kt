package com.openmausbot.companion.core

import kotlinx.serialization.SerializationException
import kotlinx.serialization.decodeFromString

enum class MobileAuthFailure(val fallbackMessage: String) {
    RATE_LIMITED("Too many sign-in attempts. Wait before trying again."),
    UNAVAILABLE("The sign-in service is unavailable. Try again later."),
    UNVERIFIED_CODE("The code could not be verified. Check the code or request a new one."),
    BROWSER_REQUIRED("Sign up or sign in."),
    CODE_DENIED("Email sign-in is unavailable."),
    SEND_UNCONFIRMED("We could not confirm that the code was sent. Check your email before requesting another code."),
    SIGN_IN_FAILED("Sign-in failed. Check the code and try again."),
}

class MobileAuthError(status: Int, val reason: MobileAuthFailure) : APIError.Status(status, reason.fallbackMessage)

internal enum class MobileAuthStep {
    START_DEVICE, REQUEST_CODE, VERIFY_CODE;

    fun error(status: Int, body: ByteArray = byteArrayOf()): MobileAuthError {
        val reason = when {
            status == 429 -> MobileAuthFailure.RATE_LIMITED
            this == START_DEVICE || status in 500..599 -> MobileAuthFailure.UNAVAILABLE
            this == VERIFY_CODE && status == 401 -> MobileAuthFailure.UNVERIFIED_CODE
            this == REQUEST_CODE && status == 403 -> {
                val detail = try {
                    CompanionJson.decodeFromString<APIErrorBody>(body.toString(Charsets.UTF_8))
                } catch (_: SerializationException) { null }
                if (detail?.error in listOf("browser_required", "not_invited")) MobileAuthFailure.BROWSER_REQUIRED else MobileAuthFailure.CODE_DENIED
            }
            this == REQUEST_CODE -> MobileAuthFailure.SEND_UNCONFIRMED
            else -> MobileAuthFailure.SIGN_IN_FAILED
        }
        return MobileAuthError(status, reason)
    }
}
