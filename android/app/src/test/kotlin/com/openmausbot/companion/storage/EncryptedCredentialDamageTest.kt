package com.openmausbot.companion.storage

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import com.google.crypto.tink.Aead
import com.google.crypto.tink.DeterministicAead
import com.google.crypto.tink.KeysetHandle
import com.google.crypto.tink.aead.AeadConfig
import com.google.crypto.tink.aead.AeadKeyTemplates
import com.google.crypto.tink.daead.DeterministicAeadConfig
import com.google.crypto.tink.daead.DeterministicAeadKeyTemplates
import com.openmausbot.companion.core.TokenStore
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class EncryptedCredentialDamageTest {
    @Test
    fun `real encrypted preferences distinguish a corrupted value from a readable token`() = runBlocking {
        AeadConfig.register()
        DeterministicAeadConfig.register()
        val context = RuntimeEnvironment.getApplication() as Context
        val raw = context.getSharedPreferences("damage-test", Context.MODE_PRIVATE)
        raw.edit().clear().commit()
        val valueAead = KeysetHandle.generateNew(AeadKeyTemplates.AES256_GCM).getPrimitive(Aead::class.java)
        val keyAead = KeysetHandle.generateNew(DeterministicAeadKeyTemplates.AES256_SIV).getPrimitive(DeterministicAead::class.java)
        val constructor = EncryptedSharedPreferences::class.java.getDeclaredConstructor(
            String::class.java, String::class.java, SharedPreferences::class.java, Aead::class.java, DeterministicAead::class.java,
        )
        constructor.isAccessible = true
        val prefs = constructor.newInstance("damage-test", "fixture-key", raw, valueAead, keyAead)
        val store = KeystoreTokenStore(prefsProvider = { prefs }, io = kotlin.coroutines.EmptyCoroutineContext)
        store.save("one", "sb_mobile_fixture")
        assertEquals(TokenStore.ReadResult.Found("sb_mobile_fixture"), store.read("one"))
        val (encryptedKey, encryptedValue) = raw.all.entries.single().let { it.key to (it.value as String) }
        val changed = (if (encryptedValue[0] == 'A') 'B' else 'A') + encryptedValue.substring(1)
        assertTrue(raw.edit().putString(encryptedKey, changed).commit())
        val result = store.read("one") as TokenStore.ReadResult.Unavailable
        assertTrue(result.damaged, "fixture result: $result")
        assertFalse(result.locked)
        assertTrue(raw.edit().putString(encryptedKey, "A").commit())
        val malformed = store.read("one") as TokenStore.ReadResult.Unavailable
        assertTrue(malformed.damaged, "malformed fixture: $malformed")
        store.remove("one")
        assertEquals(TokenStore.ReadResult.Missing, store.read("one"))
    }
}
