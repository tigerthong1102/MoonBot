package com.openmausbot.companion.core

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PhoneTwinAccountScopeTest {
    private fun connection(id: Char, issuer: String = "https://account.example.com"): Connection =
        requireNotNull(Connection.parse(issuer)).copy(
            id = "mobile-" + id.toString().repeat(64), serverEnvironmentId = "startupbot-mobile:$issuer",
        )

    @Test fun identityIsStableAcrossCredentialReplacementAndDistinctAcrossOwners() {
        val a = requireNotNull(PhoneTwinOwner.from(connection('a')))
        val b = requireNotNull(PhoneTwinOwner.from(connection('b')))
        val otherIssuer = requireNotNull(PhoneTwinOwner.from(connection('a', "https://other.example.com")))
        assertEquals(a, PhoneTwinOwner.from(connection('a').forNewPairing()))
        assertNotEquals(a, b)
        assertNotEquals(a, otherIssuer)
        assertNotEquals(PhoneTwinScope(a, 1), PhoneTwinScope(a, 2))
        assertTrue(a.directoryKey.matches(Regex("[a-f0-9]{64}")))
    }

    @Test fun rejectsUnassignedInsecureOrMismatchedIdentity() {
        val valid = connection('a')
        listOf(
            valid.copy(id = "../alice"),
            valid.copy(id = "mobile-" + "A".repeat(64)),
            valid.copy(serverEnvironmentId = null),
            valid.copy(serverEnvironmentId = "startupbot-mobile:https://other.example.com"),
            valid.copy(serverEnvironmentId = "startupbot-mobile:https://account.example.com:444"),
            valid.copy(serverEnvironmentId = "startupbot-mobile:https://account.example.com/private"),
            valid.copy(serverEnvironmentId = "startupbot-mobile:https://account.example.com?foo=bar"),
            valid.copy(serverEnvironmentId = "startupbot-mobile:https://user@account.example.com"),
            valid.copy(serverEnvironmentId = "startupbot-mobile:http://account.example.com"),
        ).forEach { assertNull(PhoneTwinOwner.from(it)) }
    }

    @Test fun storageNeverTouchesLegacyAndUsesDistinctHashedDirectories() {
        val root = java.nio.file.Files.createTempDirectory("phone-twin-scope-test").toFile()
        try {
            val legacy = File(root, "phone-twin-chat.sqlite").apply { writeText("unassigned") }
            assertTrue(PhoneTwinOwner.hasUnassignedLegacyData(root))
            val a = requireNotNull(PhoneTwinOwner.from(connection('a')))
            val b = requireNotNull(PhoneTwinOwner.from(connection('b')))
            val aFile = a.database(root).apply { writeText("private A") }
            assertEquals(aFile, requireNotNull(PhoneTwinOwner.from(connection('a'))).database(root))
            val bFile = b.database(root)
            assertTrue(!bFile.exists())
            bFile.writeText("private B")
            assertEquals("private A", aFile.readText())
            assertEquals("unassigned", legacy.readText())
        } finally {
            root.deleteRecursively()
        }
    }
}
