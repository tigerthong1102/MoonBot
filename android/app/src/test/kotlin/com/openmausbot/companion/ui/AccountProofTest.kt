package com.openmausbot.companion.ui

import com.openmausbot.companion.core.NativeAccountLogin
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class AccountProofTest {
    @Test fun wakeFromSleepRenewsExpiredProofWithoutSubmittingTheOldValue() = runBlocking {
        val prepared = PreparedAccountProof("first", 500)
        assertEquals("first", prepared.resolve(240_499) { error("not expired") })
        assertEquals("fresh", prepared.resolve(240_500) { "fresh" })
        assertEquals("renewed", prepared.resolve(0) { "renewed" })
    }

    @Test fun proofIsFreshAndCancelledAttemptsCannotFinishLater() = runBlocking {
        val form = AccountPasswordForm()
        assertNull(form.pending)
        val first = async(start = CoroutineStart.UNDISPATCHED) { form.proof() }
        val stale = checkNotNull(form.pending)
        first.cancelAndJoin()
        assertNull(form.pending)
        val second = async(start = CoroutineStart.UNDISPATCHED) { form.proof() }
        assertFalse(stale.complete("old"))
        assertTrue(checkNotNull(form.pending).complete("fresh"))
        assertEquals("fresh", second.await())
        assertNull(form.pending)
    }

    @Test fun invalidProofNeverBecomesALoginAttempt() = runBlocking {
        val form = AccountPasswordForm()
        for (bad in listOf("", "contains space", "x".repeat(2049))) {
            val attempt = async(start = CoroutineStart.UNDISPATCHED) { runCatching { form.proof() } }
            checkNotNull(form.pending).complete(bad)
            val failure = attempt.await().exceptionOrNull() as NativeAccountLogin.Failure
            assertEquals(NativeAccountLogin.Reason.UNAVAILABLE, failure.reason)
            assertNull(form.pending)
        }
    }
}
