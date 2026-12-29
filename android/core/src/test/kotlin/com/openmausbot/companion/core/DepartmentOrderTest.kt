package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class DepartmentOrderTest {
    private fun roster(json: String): Fleet {
        val bots = List(100) { index ->
            val bot = Bot("bot-$index", "thread-$index", "Agent $index", "", "", false, "green", false,
                ModelSelection("fixture", "mock"), 1.0, section = "D${index % 5}")
            when (index) {
                95 -> bot.copy(chiefOfStaff = true, section = "Leadership")
                96 -> bot.copy(pinned = true, section = "Pinned only")
                97 -> bot.copy(hidden = true, section = "Hidden")
                98 -> bot.copy(pinned = true)
                99 -> bot.copy(chiefOfStaff = true, section = " D2 ")
                else -> bot
            }
        }
        val room = Room("group", "room", "Team", emptyList(), GroupResponder("all"), "", false, 1.0, section = "Rooms")
        val dm = room.copy(id = "dm", threadId = "direct", dm = true, section = "Private")
        return CompanionJson.decodeFromString<Fleet>(json).copy(bots = bots, groups = listOf(room, dm))
    }

    @Test
    fun onlyPopulatedDepartmentsTakeTheirSavedSlotsAcrossOneHundredAgents() {
        val snapshot = roster("""{"sections":["Rooms","Empty","Hidden","Private","Pinned only","Leadership","D4","D2","D0"]}""")
        val encoded = CompanionJson.encodeToString(Fleet.serializer(), snapshot)
        var state = CompanionState().hydrate(CompanionJson.decodeFromString<Fleet>(encoded))
        val sections = state.sidebarSections
        assertEquals(listOf("Rooms", "D1", "Leadership", "D3", "D4", "D2", "D0"), sections.map { it.name })
        assertEquals(listOf("group"), sections.flatMap { it.channels }.map { it.id })
        assertEquals(listOf("bot-95", "bot-99"), sections.flatMap { it.chiefs }.map { it.id })
        assertEquals(95, sections.sumOf { it.bots.size })
        assertEquals((0 until 95 step 5).map { "bot-$it" }, sections.last().bots.map { it.id })
        assertEquals(listOf("bot-96", "bot-98"), state.pinnedBots.map { it.id })
        val reorder = CompanionJson.decodeFromString<StreamFrame>(
            """{"kind":"sections","sections":[" D4 ","","D4","D0","Missing"],"seq":8}""")
        assertEquals(8, reorder.seq)
        assertEquals(reorder, CompanionJson.decodeFromString<StreamFrame>(
            CompanionJson.encodeToString(StreamFrame.serializer(), reorder)))
        state = state.apply(reorder)
        val expected = listOf("D4", "D1", "D2", "D3", "D0", "Leadership", "Rooms")
        assertEquals(expected, state.sidebarSections.map { it.name })
        state = state.apply(CompanionJson.decodeFromString<StreamFrame>("""{"kind":"sections","sections":["D2",false]}"""))
        assertEquals(expected, state.sidebarSections.map { it.name })
        state = state.apply(CompanionJson.decodeFromString<StreamFrame>("""{"kind":"sections","sections":[]}"""))
        assertEquals(listOf("D0", "D1", "D2", "D3", "D4", "Leadership", "Rooms"), state.sidebarSections.map { it.name })
    }

    @Test
    fun orderCannotExposeRemovedDepartmentsOrSurviveAnOlderHostSnapshot() {
        var state = CompanionState().hydrate(roster("""{"sections":["Rooms","Leadership","D4","D0"]}"""))
        state = state.apply(Frame.BotDeleted("bot-95")).apply(Frame.RoomDeleted("group"))
        assertEquals(listOf("D4", "D1", "D2", "D3", "D0"), state.sidebarSections.map { it.name })
        state = state.apply(Frame.Sections(listOf("Leadership", "D3", "Rooms", "D1")))
        assertEquals(listOf("D0", "D3", "D2", "D1", "D4"), state.sidebarSections.map { it.name })
        for (source in listOf("{}", """{"sections":["D3",null,"D1"]}""")) {
            state = state.apply(Frame.Sections(listOf("D4", "D0"))).hydrate(roster(source))
            assertEquals(listOf("D0", "D1", "D2", "D3", "D4", "Leadership", "Rooms"), state.sidebarSections.map { it.name })
        }
        state = state.hydrate(Fleet(emptyList(), emptyList(), sections = listOf("D0")))
        assertTrue(state.sidebarSections.isEmpty())
    }
}
