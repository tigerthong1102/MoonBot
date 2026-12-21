package com.openmausbot.companion.core

import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals

class AnimalPatchTest {
    @Test fun selectingAMascotLeavesTheUploadedImageAlone() {
        val patch = BotProfilePatch(avatarCrop = AvatarCrop.MASCOT, mascotBody = "animal-rabbit-2")
        val payload = CompanionJson.encodeToString(patch)
        assertEquals(setOf("avatarCrop", "mascotBody"), CompanionJson.parseToJsonElement(payload).jsonObject.keys)
        assertEquals(patch, CompanionJson.decodeFromString<BotProfilePatch>(payload))
        assertEquals("{}", CompanionJson.encodeToString(BotProfilePatch()))
    }
}
