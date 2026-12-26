package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.serialization.encodeToString
import kotlinx.serialization.decodeFromString

class WorkspaceReviewTest {
    @Test fun revisionAndReorder() {
        val one = WorkspaceReview.Pin("bot:1", "One")
        val two = WorkspaceReview.Pin("group:2", "Two")
        val data = WorkspaceReview("old", listOf(one, two), false, listOf(WorkspaceReview.Note("i", "✓", false)))
        assertEquals(data, data.moving(one, -1))
        assertEquals(listOf(two, one), data.moving(one, 1).pins)
        assertEquals(data, CompanionJson.decodeFromString<WorkspaceReview>(CompanionJson.encodeToString(data)))
    }
    @Test fun keepEveryRequestAndTheFirstBackgroundTaskPerChat() {
        val groups = listOf("bot:1", null, "room:1", "bot:1", null, "room:1", "bot:2")
        val rows = groups.indices.toList()
        assertEquals(listOf(0, 1, 2, 4, 6), reviewOverview(rows) { groups[it] })
        assertEquals(rows, reviewOverview(rows) { null })
        assertEquals(rows, reviewOverview(rows) { it.toString() })
        assertEquals(emptyList<Int>(), reviewOverview(emptyList<Int>()) { null })
    }
}
