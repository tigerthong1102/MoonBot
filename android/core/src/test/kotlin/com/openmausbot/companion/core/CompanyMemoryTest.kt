package com.openmausbot.companion.core

import java.security.MessageDigest
import java.util.Base64
import kotlin.test.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import kotlinx.serialization.json.*
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody

class CompanyMemoryTest {
    private val id = "11111111-1111-4111-8111-111111111111"
    private val other = "22222222-2222-4222-8222-222222222222"
    private val key = "33333333-3333-4333-8333-333333333333"
    private val company = CompanyRecord(id, "HQ", 7, false, false, true, emptyList(), emptyList(),
        profilesOnly = true, registrationAvailable = true)
    private val page = CompanyMemory(id, listOf(
        CompanyMemory.Company(id, "HQ", false, listOf(CompanyMemory.Work("goal:$id", "Serve customers"))),
        CompanyMemory.Company(other, "Sales", false, listOf(CompanyMemory.Work("sales", "Book meetings"))),
    ), emptyList())
    private val note = MemoryItem.new(id).copy(title = "Hours", note = "9–5\nWeekdays", location = "District 1",
        companyIds = listOf(other, id), workIds = listOf("sales", "goal:$id"))
    private val saved = note.copy(key = key, revision = 1)
    private val owner = CompanionClient.MobileHistoryScope("owner", 5)

    @Test fun retiredWorkAllowsOnlyWithdrawalOfTheCurrentApproval() {
        val file = MemoryAttachment(MemoryFile("note.txt", "text/plain", 3), "ABC".toByteArray())
        val prior = saved.copy(approved = true, workIds = listOf("retired-sales", "retired-hq"), file = file.file)
        val current = page.copy(items = listOf(prior)).checked(id)
        val withdrawn = prior.copy(approved = false)
        assertTrue(current.validWork(withdrawn))
        assertTrue(current.canSave(withdrawn, null))
        assertTrue(current.canSave(withdrawn.copy(companyIds = prior.companyIds.reversed(),
            workIds = prior.workIds.reversed()), null))
        assertFalse(current.validWork(withdrawn, file))
        assertFalse(current.canSave(withdrawn, file))
        for (changed in listOf(prior, withdrawn.copy(revision = 2), withdrawn.copy(title = "Changed"),
            withdrawn.copy(note = "Changed"), withdrawn.copy(location = "Changed"), withdrawn.copy(kind = "license"),
            withdrawn.copy(file = null), withdrawn.copy(companyIds = listOf(id)),
            withdrawn.copy(workIds = listOf("retired-sales", "other")))) {
            assertFalse(current.canSave(changed, null))
        }
        assertFalse(page.canSave(withdrawn, null))
        assertFalse(current.copy(items = listOf(withdrawn)).canSave(prior, null))
        val paused = current.copy(companies = listOf(page.companies[0], page.companies[1].copy(paused = true)))
        assertFalse(paused.canSave(withdrawn, null))
    }

    @Test fun scopeApprovalAndPrivateFileRulesAreCheckedBeforeUploading() = runTest {
        assertTrue(page.canSave(note, null))
        assertTrue(page.canSave(note.copy(note = "", approved = true), null))
        assertTrue(page.canSave(note.copy(workIds = emptyList()), null))
        for (invalid in listOf(note.copy(kind = "run"), note.copy(kind = "image"), note.copy(kind = "file"),
            note.copy(title = " "), note.copy(title = "a".repeat(121)), note.copy(note = "a".repeat(3001)),
            note.copy(location = "a".repeat(181)), note.copy(note = "A\u202eB"), note.copy(location = "\n"),
            note.copy(note = "", location = ""), note.copy(workIds = listOf("sales")), note.copy(companyIds = listOf(other)),
            note.copy(workIds = listOf("sales", "goal:$id", "sales")), note.copy(workIds = listOf("unknown", "goal:$id")),
            note.copy(companyIds = listOf(id)), note.copy(companyIds = listOf(id, id)), note.copy(companyIds = listOf(id, key)),
            note.copy(key = key, revision = 1), note.copy(revision = 1))) {
            assertFalse(page.canSave(invalid, null))
        }
        val file = MemoryAttachment(MemoryFile("note.txt", "text/plain", 3), "ABC".toByteArray())
        assertTrue(page.canSave(note.copy(kind = "license", note = "", location = ""), file))
        assertFalse(page.canSave(note.copy(kind = "license", note = "", location = "", approved = true), file))
        assertFalse(page.canSave(note.copy(kind = "image"), file))
        val old = page.copy(items = listOf(saved))
        assertFalse(old.canSave(saved, null))
        assertFalse(old.canSave(saved.copy(revision = 2, title = "Changed"), null))
        assertFalse(old.canSave(saved.copy(file = file.file), null))
        val paused = old.copy(companies = listOf(page.companies[0], page.companies[1].copy(paused = true)))
        assertFalse(paused.canSave(saved.copy(companyIds = listOf(id), workIds = emptyList()), null))
        val missing = old.copy(companies = listOf(page.companies[0], page.companies[1].copy(work = emptyList())))
        assertFalse(missing.checked(id).canSave(saved.copy(title = "Changed"), null))
        var calls = 0
        fun wire(record: CompanyRecord = company) = CompanyMemoryWire("owner", record) { _, _ ->
            calls++
            error("Dispatch not allowed")
        }
        assertFails { wire().execute(paused, MemoryRequest.Delete(saved)) }
        assertFails { wire().execute(null, MemoryRequest.Save(note, file)) }
        assertFails { wire().execute(page, MemoryRequest.Save(note.copy(companyIds = listOf(other)), file)) }
        assertFails { wire(company.copy(paused = true)).execute(page, MemoryRequest.Save(note, file)) }
        assertFails { wire(company.copy(revoked = true)).execute(null, MemoryRequest.Load) }
        assertFails { wire(company.copy(registrationAvailable = false)).execute(null, MemoryRequest.Load) }
        assertEquals(0, calls)
    }

    @Test fun persianMemoryKeepsTextBoundariesAndNeverPermitsFormatCharactersInFileNames() {
        val word = "نرم‌افزاری"
        val persian = note.copy(title = "شرکت $word", note = "آموزش\n$word", location = "پارک فناوری‌های نو", approved = true)
        assertTrue(page.canSave(persian, null))
        assertTrue(MemoryItem.validNote(word + "ا".repeat(3000 - word.length)))
        assertFalse(MemoryItem.validNote(word + "ا".repeat(3001 - word.length)))
        assertFalse(MemoryFile("$word.md", "text/markdown", 5).valid)
        for (bad in listOf("\u200cا", "ا\u200c", "ا\n\u200cب", "ا\u200c\tب", "ا\u200c1", "ا\u200dب", "ا\u202eب")) {
            assertFalse(page.canSave(persian.copy(title = bad), null))
            assertFalse(page.canSave(persian.copy(note = bad), null))
            assertFalse(page.canSave(persian.copy(location = bad), null))
        }
    }

    @Test fun fileTypeNameAndSizeMustMatchBytesAndNoSensitiveValuesAreLogged() {
        val text = "A private lesson"
        val meta = MemoryFile("private.md", "text/markdown", text.length)
        val original = text.toByteArray()
        val file = MemoryAttachment(meta, original)
        original.fill(0)
        assertEquals(text, file.excerpt)
        assertEquals(text, file.data.decodeToString())
        for (value in listOf(meta, note, file, page, page.companies.first(), page.companies.first().work.first())) {
            assertTrue(listOf("private", "Weekdays", "Serve customers", "HQ").none { it in value.toString() })
        }
        for (invalid in listOf(meta.copy(name = "../a.md"), meta.copy(name = "a:b.md"), meta.copy(name = "pay.exe"),
            meta.copy(size = 0), meta.copy(size = 4_194_305), meta.copy(type = "application/pdf"),
            MemoryFile("scan.png", "image/png", text.length), MemoryFile("scan.pdf", "application/pdf", text.length))) {
            assertFails { MemoryAttachment(invalid, text.toByteArray()) }
        }
        assertFails { MemoryAttachment(meta.copy(size = 1), byteArrayOf(0)) }
        assertFails { MemoryAttachment(meta.copy(size = 1), byteArrayOf(-1)) }
    }

    @Test fun batchedUploadEditDownloadAndDeleteUseOneShotScopedRequests() = runTest {
        val address = "https://mobile.example.invalid"
        val env = "startupbot-mobile:$address"
        val connection = requireNotNull(Connection.parse(address)).copy(serverEnvironmentId = env)
        val token = "sb_mobile_owned1_" + "A".repeat(43)
        val bytes = "x".repeat(7 * 12_288 + 1).toByteArray()
        val file = MemoryAttachment(MemoryFile("guide.md", "text/markdown", bytes.size), bytes)
        val first = saved.copy(file = file.file, companyIds = saved.companyIds.sorted(), workIds = saved.workIds.sorted())
        val second = first.copy(title = "New title", revision = 2)
        val actions = mutableListOf<String>()
        val parts = mutableListOf<String>()
        var upload = ""
        val client = CompanionClient(connection, token, OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val response = when (req.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"$env","label":"Fixture"}"""
                "/api/opc" -> {
                    assertEquals("Bearer $token", req.header("Authorization"))
                    assertEquals("5", req.header("X-StartupBot-History-Generation"))
                    assertEquals("no-store", req.header("Cache-Control"))
                    assertTrue(req.body!!.isOneShot())
                    val buffer = okio.Buffer()
                    req.body!!.writeTo(buffer)
                    val body = CompanionJson.parseToJsonElement(buffer.readUtf8()).jsonObject
                    assertEquals(JsonPrimitive("owner"), body["account"])
                    assertEquals(JsonPrimitive(id), body["id"])
                    val action = body.getValue("action").jsonPrimitive.content
                    actions.add(action)
                    val common = setOf("account", "id", "action")
                    val part = body["part"]?.jsonPrimitive?.int ?: -1
                    val range = if (part == 0) setOf("part", "count") else setOf("part")
                    when (action) {
                        "memoryList" -> {
                            assertEquals(common, body.keys)
                            CompanionJson.encodeToJsonElement(page).toString()
                        }
                        "memoryPart" -> {
                            assertEquals(common + setOf("upload", "data") + range, body.keys)
                            assertEquals(if (part == 0) JsonPrimitive(7) else null, body["count"])
                            if (part == 0) upload = body.getValue("upload").jsonPrimitive.content
                            assertTrue(companyId.matches(upload))
                            assertEquals(JsonPrimitive(upload), body["upload"])
                            assertEquals(parts.size * 7, part)
                            parts.add(body.getValue("data").jsonPrimitive.content)
                            receipt(upload, part, if (part == 0) 7 else null).decodeToString()
                        }
                        "memorySave" -> {
                            val item = body.getValue("item").jsonObject
                            assertFalse("file" in item)
                            if (item["key"] == JsonPrimitive("")) {
                                assertEquals(common + setOf("item", "upload", "file"), body.keys)
                                assertEquals(JsonPrimitive(upload), body["upload"])
                                assertEquals(CompanionJson.encodeToJsonElement(file.file), body["file"])
                                assertEquals(CompanionJson.encodeToJsonElement(note), item)
                                CompanionJson.encodeToJsonElement(first).toString()
                            } else {
                                assertEquals(common + "item", body.keys)
                                CompanionJson.encodeToJsonElement(second).toString()
                            }
                        }
                        "memoryFile" -> {
                            assertEquals(common + setOf("key", "revision") + range, body.keys)
                            assertEquals(if (part == 0) JsonPrimitive(7) else null, body["count"])
                            assertEquals(JsonPrimitive(key), body["key"])
                            assertEquals(JsonPrimitive(2), body["revision"])
                            buildJsonObject {
                                put("id", id); put("key", key); put("revision", 2); put("part", part)
                                if (part == 0) put("count", 7)
                                put("data", parts[part / 7])
                            }.toString()
                        }
                        "memoryDelete" -> {
                            assertEquals(common + setOf("key", "revision"), body.keys)
                            assertEquals(JsonPrimitive(2), body["revision"])
                            """{"id":"$id","key":"$key","deleted":true}"""
                        }
                        else -> error("Unexpected action")
                    }
                }
                else -> error("Unexpected route")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("Fixture")
                .header("Content-Type", "application/json").body(response.toResponseBody()).build()
        }.build())
        suspend fun request(input: CompanyMemory?, command: MemoryRequest) =
            client.companyMemory(owner, company, input, command) {}
        assertEquals(page, request(null, MemoryRequest.Load))
        assertEquals(first, request(page, MemoryRequest.Save(note, file)))
        assertEquals(listOf(7 * 16_384, 4), parts.map { it.length })
        assertEquals(Base64.getEncoder().encodeToString(byteArrayOf(120)), parts.last())
        assertEquals(second, request(page.copy(items = listOf(first)), MemoryRequest.Save(first.copy(title = " New title "))))
        val current = page.copy(items = listOf(second))
        val result = request(current, MemoryRequest.Download(second)) as MemoryAttachment
        assertContentEquals(bytes, result.data)
        assertEquals(MemoryResult.Deleted, request(current, MemoryRequest.Delete(second)))
        assertEquals(listOf("memoryList", "memoryPart", "memoryPart", "memorySave", "memorySave",
            "memoryFile", "memoryFile", "memoryDelete"), actions)
    }

    private fun twoBatches() = MemoryAttachment(MemoryFile("guide.md", "text/markdown", 86_017), ByteArray(86_017) { 65 })

    private fun receipt(upload: String, part: Int? = null, count: Int? = null) = buildJsonObject {
        put("id", id)
        put("upload", upload)
        if (part == null) put("discarded", true) else put("part", part)
        if (count != null) put("count", count)
    }.toString().encodeToByteArray()

    private fun listing(rows: List<MemoryItem>, next: String? = null, version: String? = null) = buildJsonObject {
        put("id", id)
        put("companies", CompanionJson.encodeToJsonElement(page.companies))
        put("items", CompanionJson.encodeToJsonElement(rows))
        if (next != null) put("next", next)
        if (version != null) put("version", version)
    }

    private fun row(index: Int) = saved.copy(key = index.toString(16).padStart(8, '0') + "-1111-4111-8111-111111111111")

    @Test fun memoryListLargerThanFourMiBLoadsOneConsistentSnapshotInOrder() = runTest {
        val text = "文".repeat(3000)
        val items = List(460) { row(it).copy(note = text) }
        val pages = items.chunked(50)
        var calls = 0
        var total = 0
        val wire = CompanyMemoryWire("owner", company) { body, limit ->
            assertEquals(4_194_304, limit)
            assertEquals(buildJsonObject {
                put("action", "memoryList"); put("id", id); put("account", "owner")
                if (calls > 0) { put("after", "page-$calls"); put("version", "snapshot") }
            }, body)
            val rows = pages[calls++]
            val result = if (calls == pages.size) listing(rows) else listing(rows, "page-$calls", "snapshot")
            result.toString().encodeToByteArray().also { total += it.size }
        }
        val loaded = wire.execute(null, MemoryRequest.Load)
        assertTrue(total > 4_194_304)
        assertEquals(pages.size, calls)
        assertEquals(page.copy(items = items), loaded)
    }

    @Test fun listingRejectsChangedSnapshotsDuplicatesMalformedTokensAndCycles() = runTest {
        val first = listing(listOf(row(0)), "a", "v")
        val second = listing(listOf(row(1)), "b", "v")
        val last = listing(listOf(row(2)))
        val changed = JsonObject(last + ("companies" to CompanionJson.encodeToJsonElement(page.companies.reversed())))
        for (responses in listOf(
            listOf(listing(listOf(saved), "a")), listOf(listing(listOf(saved), version = "v")),
            listOf(listing(listOf(saved), "", "v")), listOf(listing(listOf(saved), "a", "文".repeat(86))),
            listOf(JsonObject(first + ("next" to JsonPrimitive(1)))), listOf(JsonObject(first + ("version" to JsonNull))),
            listOf(listing(emptyList(), "a", "v")), listOf(first, listing(emptyList())),
            listOf(first, changed), listOf(first, listing(listOf(row(0)))),
            listOf(first, listing(listOf(row(1)), "b", "other")),
            listOf(first, second, listing(listOf(row(2)), "a", "v")),
        )) {
            var calls = 0
            val wire = CompanyMemoryWire("owner", company) { _, _ -> responses[calls++].toString().encodeToByteArray() }
            assertFailsWith<IllegalArgumentException> { wire.execute(null, MemoryRequest.Load) }
            assertEquals(responses.size, calls)
        }
        var calls = 0
        val unbounded = CompanyMemoryWire("owner", company) { _, _ ->
            calls++
            listing(listOf(row(calls)), "page-$calls", "v").toString().encodeToByteArray()
        }
        assertFailsWith<IllegalArgumentException> { unbounded.execute(null, MemoryRequest.Load) }
        assertEquals(128, calls)
    }

    @Test fun maximumAttachmentUses49RequestsPerDirectionAndPreservesDigest() = runTest {
        val bytes = ByteArray(4_194_304) { (65 + (it / 12_288 + it % 23) % 26).toByte() }
        val file = MemoryAttachment(MemoryFile("guide.txt", "text/plain", bytes.size), bytes)
        val item = saved.copy(file = file.file)
        val stored = mutableListOf<String>()
        var upload = ""
        var uploads = 0
        var downloads = 0
        val wire = CompanyMemoryWire("owner", company) { body, limit ->
            val part = body["part"]?.jsonPrimitive?.int
            when (body.getValue("action").jsonPrimitive.content) {
                "memoryPart" -> {
                    requireNotNull(part)
                    if (uploads == 0) upload = body.getValue("upload").jsonPrimitive.content
                    assertEquals(JsonPrimitive(upload), body["upload"])
                    assertEquals(uploads++ * 7, part)
                    assertEquals(stored.size, part)
                    val count = minOf(7, 342 - part)
                    assertEquals(JsonPrimitive(count), body["count"])
                    assertTrue(body.toString().encodeToByteArray().size <= 131_072)
                    val parts = body.getValue("data").jsonPrimitive.content.chunked(16_384)
                    assertEquals(count, parts.size)
                    stored.addAll(parts)
                    receipt(upload, part, count)
                }
                "memorySave" -> {
                    assertEquals(342, stored.size)
                    assertEquals(JsonPrimitive(upload), body["upload"])
                    CompanionJson.encodeToJsonElement(item).toString().encodeToByteArray()
                }
                "memoryFile" -> {
                    requireNotNull(part)
                    assertEquals(downloads++ * 7, part)
                    val count = minOf(7, 342 - part)
                    assertEquals(JsonPrimitive(count), body["count"])
                    assertTrue(limit in 1..131_072)
                    buildJsonObject {
                        put("id", id); put("key", key); put("revision", 1); put("part", part); put("count", count)
                        put("data", stored.subList(part, part + count).joinToString(""))
                    }.toString().encodeToByteArray()
                }
                else -> error("Unexpected request")
            }
        }
        assertEquals(item, wire.execute(page, MemoryRequest.Save(note, file)))
        val result = wire.execute(page.copy(items = listOf(item)), MemoryRequest.Download(item)) as MemoryAttachment
        assertEquals(49, uploads)
        assertEquals(49, downloads)
        val sha256 = MessageDigest.getInstance("SHA-256")
        assertContentEquals(sha256.digest(bytes), sha256.digest(result.data))
    }

    @Test fun missingOrWrongBatchCountsNeverAdvanceTheTransfer() = runTest {
        val file = MemoryAttachment(MemoryFile("guide.txt", "text/plain", 12_289), ByteArray(12_289) { 65 })
        val item = saved.copy(file = file.file)
        val data = Base64.getEncoder().encodeToString(file.data)
        for (count in listOf(null, JsonPrimitive(1), JsonPrimitive(3), JsonPrimitive("2"))) {
            val actions = mutableListOf<String>()
            val wire = CompanyMemoryWire("owner", company) { body, _ ->
                actions.add(body.getValue("action").jsonPrimitive.content)
                val upload = body["upload"]?.jsonPrimitive?.content
                if (body["discard"] == JsonPrimitive(true)) receipt(requireNotNull(upload)) else buildJsonObject {
                    put("id", id); put("part", 0)
                    if (count != null) put("count", count)
                    if (upload != null) put("upload", upload) else {
                        put("key", key); put("revision", 1); put("data", data)
                    }
                }.toString().encodeToByteArray()
            }
            assertFailsWith<IllegalArgumentException> { wire.execute(page, MemoryRequest.Save(note, file)) }
            assertFailsWith<IllegalArgumentException> { wire.execute(page.copy(items = listOf(item)), MemoryRequest.Download(item)) }
            assertEquals(listOf("memoryPart", "memoryPart", "memoryFile"), actions)
        }
    }

    @Test fun cancelledResponseCannotStartAnotherPageOrDownloadBatch() = runTest {
        val item = saved.copy(file = twoBatches().file)
        for (operation in listOf(MemoryRequest.Load, MemoryRequest.Download(item))) {
            var calls = 0
            val wire = CompanyMemoryWire("owner", company) { _, _ ->
                calls++
                currentCoroutineContext().cancel()
                val result = if (operation == MemoryRequest.Load) listing(listOf(item), "a", "v") else buildJsonObject {
                    put("id", id); put("key", key); put("revision", 1); put("part", 0); put("count", 7)
                    put("data", "QUFB".repeat(28_672))
                }
                result.toString().encodeToByteArray()
            }
            val attempt = launch { wire.execute(page.copy(items = listOf(item)), operation) }
            attempt.join()
            assertTrue(attempt.isCancelled)
            assertEquals(1, calls)
        }
    }

    @Test fun rejectedSavesReleaseOwnerQuotaBeforeAnExplicitRetry() = runTest {
        val file = twoBatches()
        val row = saved.copy(file = file.file)
        val staged = mutableListOf<String>()
        val savedUploads = mutableListOf<String>()
        val discarded = mutableListOf<String>()
        val wire = CompanyMemoryWire("owner", company) { body, _ ->
            val upload = body.getValue("upload").jsonPrimitive.content
            assertTrue(companyId.matches(upload))
            assertEquals(JsonPrimitive("owner"), body["account"])
            assertEquals(JsonPrimitive(id), body["id"])
            when {
                body["discard"] == JsonPrimitive(true) -> {
                    assertEquals(setOf("account", "id", "action", "upload", "discard"), body.keys)
                    assertEquals(JsonPrimitive("memoryPart"), body["action"])
                    assertEquals(listOf(upload, upload), staged)
                    discarded.add(upload)
                    staged.removeAll { it == upload }
                    receipt(upload)
                }
                body["action"] == JsonPrimitive("memoryPart") -> {
                    assertTrue(staged.size < 2)
                    val part = body.getValue("part").jsonPrimitive.int
                    assertEquals(staged.size * 7, part)
                    staged.add(upload)
                    receipt(upload, part, if (part == 0) 7 else null)
                }
                else -> {
                    assertEquals(JsonPrimitive("memorySave"), body["action"])
                    assertEquals(listOf(upload, upload), staged)
                    savedUploads.add(upload)
                    if (savedUploads.size <= 2) throw APIError.Status(409, "opc_busy")
                    CompanionJson.encodeToJsonElement(row).toString().encodeToByteArray()
                }
            }
        }
        repeat(2) {
            val failure = assertFailsWith<APIError.Status> { wire.execute(page, MemoryRequest.Save(note, file)) }
            assertEquals("opc_busy", failure.serverMessage)
            assertTrue(staged.isEmpty())
        }
        assertEquals(row, wire.execute(page, MemoryRequest.Save(note, file)))
        assertEquals(3, savedUploads.distinct().size)
        assertEquals(savedUploads.take(2), discarded)
    }

    @Test fun cancellationDuringAChunkDiscardsTheOriginalUploadOnce() = runTest {
        val started = CompletableDeferred<Unit>()
        val parts = mutableListOf<Int>()
        val discarded = mutableListOf<String>()
        var upload = ""
        val wire = CompanyMemoryWire("owner", company) { body, _ ->
            assertEquals(JsonPrimitive("memoryPart"), body["action"])
            val uuid = body.getValue("upload").jsonPrimitive.content
            if (body["discard"] == JsonPrimitive(true)) {
                yield()
                discarded.add(uuid)
                receipt(uuid)
            } else {
                val part = body.getValue("part").jsonPrimitive.int
                parts.add(part)
                if (part == 7) {
                    started.complete(Unit)
                    awaitCancellation()
                }
                upload = uuid
                receipt(uuid, part, 7)
            }
        }
        val attempt = launch { wire.execute(page, MemoryRequest.Save(note, twoBatches())) }
        started.await()
        attempt.cancelAndJoin()
        assertTrue(attempt.isCancelled)
        assertEquals(listOf(0, 7), parts)
        assertEquals(listOf(upload), discarded)
    }

    @Test fun discardTimeoutDoesNotMaskOrReplayAnUnconfirmedSave() = runTest {
        val calls = mutableListOf<String>()
        val wire = CompanyMemoryWire("owner", company) { body, _ ->
            val action = body.getValue("action").jsonPrimitive.content
            calls.add(action)
            if (action == "memorySave") throw APIError.Transport("Receipt lost")
            if (body["discard"] == JsonPrimitive(true)) awaitCancellation()
            receipt(body.getValue("upload").jsonPrimitive.content, body.getValue("part").jsonPrimitive.int,
                body["count"]?.jsonPrimitive?.int)
        }
        val failure = assertFailsWith<APIError.Transport> { wire.execute(page, MemoryRequest.Save(note, twoBatches())) }
        assertEquals("Receipt lost", failure.detail)
        assertEquals(listOf("memoryPart", "memoryPart", "memorySave", "memoryPart"), calls)
    }

    @Test fun deniedOrInvalidatedScopeCannotIssueAnotherRequest() = runTest {
        for (failure in listOf(APIError.Status(401), APIError.Status(403), APIError.Status(409, "account_changed"),
            APIError.Status(409, "history_changed"), CompanyWorkspace.ScopeChanged())) {
            var calls = 0
            val wire = CompanyMemoryWire("owner", company) { _, _ -> calls++; throw failure }
            assertSame(failure, assertFails { wire.execute(page, MemoryRequest.Save(note, twoBatches())) })
            assertEquals(1, calls)
        }
    }

    @Test fun rejectMismatchedAndNoncanonicalReceiptsWithoutRetry() = runTest {
        val file = MemoryAttachment(MemoryFile("a.txt", "text/plain", 1), byteArrayOf(65))
        val row = saved.copy(file = file.file)
        val known = page.copy(items = listOf(row))
        var attempts = 0
        var discards = 0
        fun reply(value: String) = CompanyMemoryWire("owner", company) { body, _ ->
            if (body["discard"] == JsonPrimitive(true)) discards++ else attempts++
            value.encodeToByteArray()
        }
        val wire = CompanionJson.encodeToJsonElement(known).toString()
        for (bad in listOf(wire.replaceFirst(id, other), wire.replace("\"approved\":false", "\"approved\":\"false\""),
            wire.replace("\"revision\":1", "\"revision\":\"1\""), wire.replace("a.txt", "run.exe"),
            wire.replace("\"workIds\"", "\"bad\""), wire.replace("\"kind\"", "\"extra\":false,\"kind\""))) {
            assertFails { reply(bad).execute(null, MemoryRequest.Load) }
        }
        assertFails { reply("""{"id":"$id","part":0,"upload":"$other"}""").execute(page, MemoryRequest.Save(note, file)) }
        val expected = CompanionJson.encodeToJsonElement(saved).toString()
        assertFails { reply(expected.replace("Hours", "Different")).execute(page, MemoryRequest.Save(note)) }
        assertFails { reply("""{"id":"$id","key":"$other","deleted":true}""").execute(known, MemoryRequest.Delete(row)) }
        val part = """{"id":"$id","key":"$key","revision":1,"part":0,"data":"QQ=="}"""
        for (bad in listOf(part.replace(key, other), part.replace("QQ==", "QQ"), part.replace("QQ==", "QUI="),
            part.replace("\"revision\":1", "\"revision\":2"), part.replace("\"part\":0", "\"part\":1"))) {
            assertFails { reply(bad).execute(known, MemoryRequest.Download(row)) }
        }
        assertEquals(14, attempts)
        assertEquals(1, discards)
    }
}
