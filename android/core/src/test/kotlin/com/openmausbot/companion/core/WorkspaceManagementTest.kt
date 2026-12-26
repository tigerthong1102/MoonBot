package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlinx.serialization.decodeFromString

class WorkspaceManagementTest {
    @Test fun metadataProjection() {
        val skills = CompanionJson.decodeFromString<WorkspaceSkills>("""{"skills":[{"name":"test","enabled":true,"description":"ignored","files":["ignored"]}],"library":[]}""")
        assertEquals("test", skills.skills.single().name)
        assertEquals(true, skills.skills.single().enabled)
        val memory = CompanionJson.decodeFromString<WorkspaceMemoryCapacity>("""{"index":{"lines":3,"bytes":90,"maxLines":100,"maxBytes":10000,"hash":"ignored"},"text":"ignored"}""")
        assertEquals(90L, memory.index.bytes)
        val vault = CompanionJson.decodeFromString<WorkspaceVaultIndex>("""{"secrets":[{"id":"test","name":"ignored"}],"logins":[{"id":"other","username":"ignored"}]}""")
        assertEquals(1, vault.secrets.size)
        assertEquals(1, vault.logins.size)
        assertFails { CompanionJson.decodeFromString<WorkspaceVaultIndex>("""{"secrets":[]}""") }
    }
}
