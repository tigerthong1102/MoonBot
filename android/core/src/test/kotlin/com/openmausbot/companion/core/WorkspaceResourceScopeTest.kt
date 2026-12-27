package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class WorkspaceResourceScopeTest {
    @Test fun sameIdRepairedOrOfflineThenLiveIsNotSameAccess() {
        val scope = WorkspaceResourceScope("same", 1L, 1L)
        assertTrue(scope.permits(scope))
        assertFalse(scope.permits(null))
        assertFalse(scope.permits(scope.copy(clientEpoch = 2L)))
        assertFalse(scope.permits(scope.copy(liveEpoch = 2L)))
        assertFalse(scope.permits(scope.copy(connectionId = "different")))
    }

    @Test fun botVisibilityAndPathAreRequired() {
        val scope = WorkspaceResourceScope("same", 1L, 1L)
        assertTrue(scope.permits(scope, "bot_1", setOf("bot_1")))
        assertFalse(scope.permits(scope, "bot_1", emptySet()))
        assertFalse(scope.permits(scope, "../secret", setOf("../secret")))
    }
}
