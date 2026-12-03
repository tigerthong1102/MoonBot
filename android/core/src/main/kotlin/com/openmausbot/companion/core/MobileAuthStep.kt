package com.openmausbot.companion.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException

@Serializable
private data class MobileErrorEnvelope(val error: MobileErrorCode)

@Serializable
private data class MobileErrorCode(val code: String)

enum class MobileAuthFailure(val fallbackMessage: String) {
    RATE_LIMITED("Too many sign-in attempts. Wait before trying again."),
    UNAVAILABLE("The sign-in service is unavailable. Try again later."),
    UNVERIFIED_CODE("The code could not be verified. Check the code or request a new one."),
    SEND_UNCONFIRMED("We could not confirm that the code was sent. Check your email before requesting another code."),
    SIGN_IN_FAILED("Sign-in failed. Check the code and try again."),
}

class MobileAuthError(status: Int, val reason: MobileAuthFailure) : APIError.Status(status, reason.fallbackMessage)

internal enum class MobileAuthStep {
    REQUEST_CODE, VERIFY_CODE;

    fun error(status: Int, data: ByteArray): MobileAuthError {
        val code = try {
            CompanionJson.decodeFromString<MobileErrorEnvelope>(data.toString(Charsets.UTF_8)).error.code
        } catch (_: SerializationException) { null }

        val reason = when {
            status == 429 -> MobileAuthFailure.RATE_LIMITED
            status in 500..599 -> MobileAuthFailure.UNAVAILABLE
            this == VERIFY_CODE && status == 401 && code == "signed_out" -> MobileAuthFailure.UNVERIFIED_CODE
            this == REQUEST_CODE -> MobileAuthFailure.SEND_UNCONFIRMED
            else -> MobileAuthFailure.SIGN_IN_FAILED
        }
        return MobileAuthError(status, reason)
    }
}
