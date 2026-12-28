package com.openmausbot.companion.core

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals

class OverviewClientTest {
    private lateinit var server: MockWebServer
    private lateinit var connection: Connection
    private lateinit var client: CompanionClient

    @BeforeTest
    fun setUp() {
        server = MockWebServer()
        server.start()
        connection = requireNotNull(Connection.parse(server.url("/").toString()))
        client = CompanionClient(connection, "paired-token")
    }

    @AfterTest
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun accountIconUpdatesOnlyTheSelectedField() = runBlocking {
        server.enqueue(json("""{"owner":"one","home":"JP:gassho","mascot":"animal-cat","homeRevision":"h1","mascotRevision":"m1"}"""))
        val snapshot = client.accountAppearance(null, "", "")
        assertEquals("JP:gassho", snapshot.home)
        val read = server.takeRequest()
        assertEquals("/api/discovery", read.path)
        assertEquals(true, read.body.readUtf8().contains("appearance.read"))
        server.enqueue(json("""{"owner":"one","home":"JP:gassho","mascot":"animal-dog","homeRevision":"h1","mascotRevision":"m2"}"""))
        val updated = client.accountAppearance(snapshot, "mascot", "animal-dog")
        assertEquals("animal-dog", updated.mascot)
        val request = server.takeRequest().body.readUtf8()
        assertEquals(true, request.contains(""""action":"appearance.save""""))
        assertEquals(true, request.contains(""""revision":"m1""""))
        assertEquals(false, request.contains("home"))
    }

    @Test
    fun followedTopicsAndAlertsUseTheAccountConnection() = runBlocking {
        server.enqueue(json("""{"owner":"account-1","revision":"version-1","settings":{"follow":["coding"],"mute":["marketing"],"learn":false,"measure":false,"enabled":true,"alerts":true,"dismissed":true},"edition":"en","stories":[{"title":"Meet the new feature","href":"https://blog.startupbot.ai/en/blog/release/","topic":"coding","pinned":true},{"title":"New coding article","href":"https://news.startupbot.ai/en/news/code/","topic":"coding"}],"news":[{"title":"New coding article","href":"https://news.startupbot.ai/en/news/code/","topic":"coding","reason":"follow"}],"blog":[],"topics":{"coding":"Coding"},"tip":"Test the change."}"""))
        val snapshot = client.updates("en-US")
        assertEquals(true, snapshot.settings.alerts)
        assertEquals(false, snapshot.settings.learn)
        assertEquals("en", snapshot.edition)
        assertEquals(2, snapshot.headlines.size)
        assertEquals(true, snapshot.headlines.first().pinned)
        assertEquals("Meet the new feature", snapshot.headlines.first().title)
        assertEquals(snapshot.news.first().href, snapshot.headlines.last().href)
        assertEquals("coding", snapshot.news.first().topic)
        val first = server.takeRequest()
        assertEquals("POST", first.method)
        assertEquals("/api/discovery", first.path)
        assertEquals("Bearer paired-token", first.getHeader("Authorization"))
        server.enqueue(json("""{"ok":true}"""))
        client.changeUpdates(snapshot, "save", snapshot.settings)
        val request = server.takeRequest().body.readUtf8()
        assertEquals(true, request.contains(""""alerts":true"""))
        assertEquals(false, request.contains("dismissed"))
        server.enqueue(json("""{"subscribed":true,"story":{"title":"New coding article","href":"https://news.startupbot.ai/en/news/code/","topic":"coding","reason":"follow"}}"""))
        assertEquals(snapshot.news.first().href, client.nextArticle("en-US").story?.href)
        server.enqueue(json("""{"subscribed":false}"""))
        assertEquals(null, client.nextArticle("en-US").story)
    }

    @Test
    fun questionConsentDoesNotSubscribeToAlerts() = runBlocking {
        server.enqueue(json("""{"subscribed":false,"profile":{"owner":"acct","revision":"v1","settings":{"questions":true,"enabled":true,"follow":[],"mute":[],"learn":false,"measure":false,"alerts":false}}}"""))
        val result = client.nextArticle("vi")
        server.takeRequest()
        val profile = requireNotNull(result.profile)
        assertEquals(true, profile.settings.questions)
        assertEquals(false, result.subscribed)
        server.enqueue(json("""{"ok":true}"""))
        client.recordQuestion("margin", profile)
        assertEquals("""{"owner":"acct","revision":"v1","action":"pulse","key":"q.margin"}""", server.takeRequest().body.readUtf8())
    }

    @Test
    fun fetchesABotOverview() = runBlocking {
        server.enqueue(json(fixtureText("bot-overview")))

        val overview = client.overview("bot-1")

        assertEquals("Kiwi", overview.who.name)
        val request = server.takeRequest()
        assertEquals("GET", request.method)
        assertEquals("/api/bots/bot-1/overview", request.path)
        assertEquals("Bearer paired-token", request.getHeader("Authorization"))
    }

    private fun json(body: String, code: Int = 200): MockResponse = MockResponse()
        .setResponseCode(code)
        .setHeader("Content-Type", "application/json")
        .setBody(body)
}
