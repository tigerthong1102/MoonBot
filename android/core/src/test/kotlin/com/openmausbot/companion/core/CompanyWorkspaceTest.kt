package com.openmausbot.companion.core

import kotlin.test.*
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody

class CompanyWorkspaceTest {
    private val owner = CompanionClient.MobileHistoryScope("owner", 9)
    private val id = "11111111-1111-4111-8111-111111111111"
    private val created = "22222222-2222-4222-8222-222222222222"
    private val index = CompanyIndex(15, listOf(CompanyIndex.Entry(id, "Studio")), false)
    private val input = CompanyProfileInput("New", "Grow", "Books", "Readers", "Owner", "Local store", "new", "vi")
    private val origin = "https://mobile.example.invalid"
    private val env = "startupbot-mobile:$origin"
    private val connection = requireNotNull(Connection.parse(origin)).copy(serverEnvironmentId = env)
    private val token = "sb_mobile_owned1_" + "A".repeat(43)

    @Test fun gatewaySessionFamiliesAreStrictAndBoundToTheStandaloneOrigin() {
        for (prefix in listOf("sb_mobile_", "sb_mobile_owned1_", "sb_mobile_review1_")) {
            for (size in listOf(42, 43, 44)) {
                val client = CompanionClient(connection, prefix + "_".repeat(size))
                assertEquals(size == 43, client.hasCompanySession)
            }
        }
        for (bad in listOf(token + " ", token.dropLast(1) + "?", token.replace("owned1", "owner1"), "desktop")) {
            assertFalse(CompanionClient(connection, bad).hasCompanySession)
        }
        assertFalse(CompanionClient(connection.copy(serverEnvironmentId = "startupbot-mobile:other"), token).hasCompanySession)
    }

    @Test fun readsNeverVisitAndManagementRequiresWritableRecordAndAction() {
        val paid = listOf("kenPlan", "kenAsk", "kenAdapt")
        val record = CompanyRecord(id, "Studio", 4, false, false, false, listOf("week") + paid,
            listOf(CompanyRecord.Draft("task", "week", "Draft", "review")))
        fun body(op: CompanyOperation, row: CompanyRecord? = record, review: Boolean = false) =
            op.payload("owner", index.copy(reviewOnly = review), row)
        assertEquals("read", body(CompanyOperation.Read(id), review = true).getValue("action").jsonPrimitive.content)
        assertFails { body(CompanyOperation.Read(created)) }
        assertEquals(listOf("week"), record.draftKinds)
        for (kind in paid) assertFails { body(CompanyOperation.Draft(kind)) }
        assertFails { body(CompanyOperation.Review("other", true)) }
        assertFails { body(CompanyOperation.Create(input), review = true) }
        for (op in listOf(CompanyOperation.Pause(true), CompanyOperation.Draft("week"), CompanyOperation.Review("task", true))) {
            val request = body(op)
            assertEquals(4L, request.getValue("revision").jsonPrimitive.long)
            assertEquals(id, request.getValue("id").jsonPrimitive.content)
            assertFails { body(op, record.copy(stale = true)) }
            assertFails { body(op, record.copy(revoked = true)) }
            assertFails { body(op, review = true) }
            assertFails { body(op, null) }
        }
        for (bad in listOf(input.copy(name = " "), input.copy(goal = "x\ny"), input.copy(source = "x".repeat(201)),
            input.copy(stage = "none"), input.copy(locale = "bad"), input.copy(business = "a\u202eb"))) {
            assertFalse(bad.complete)
            assertFails { body(CompanyOperation.Create(bad)) }
        }
    }

    @Test fun profilesOnlyMasksWorkButPermitsSafeRenameAndAuthorizedPause() {
        val record = CompanyRecord(id, "Studio", 4, false, false, true, listOf("week"),
            listOf(CompanyRecord.Draft("t", "week", "Paid task", "review")),
            registrationAvailable = true, renameAvailable = true)
        val limited = index.copy(profilesOnly = true)
        val rename = CompanyOperation.Rename(id, 4, " Typo fixed ")
        for ((directory, input) in listOf(limited to record, index to record.copy(profilesOnly = true))) {
            val restricted = input.forDirectory(directory)
            assertTrue(restricted.registrationAvailable && restricted.profilesOnly)
            assertTrue(restricted.tasks.isEmpty() && restricted.draftKinds.isEmpty())
            assertFalse(restricted.hasRemaining)
            assertFails { CompanyOperation.Draft("week").payload("owner", directory, input) }
            assertFails { CompanyOperation.Review("t", true).payload("owner", directory, input) }
            assertEquals(JsonPrimitive("pause"), CompanyOperation.Pause(true).payload("owner", directory, input)["action"])
            assertFails { CompanyOperation.Pause(true).payload("owner", directory, input.copy(pauseAvailable = false)) }
            val body = rename.payload("owner", directory, input)
            assertEquals(setOf("id", "revision", "name", "account", "action"), body.keys)
            assertEquals(JsonPrimitive("rename"), body["action"])
            assertEquals(JsonPrimitive("Typo fixed"), body["name"])
            assertEquals(JsonPrimitive(4L), body["revision"])
            assertEquals(JsonPrimitive(id), body["id"])
            assertFails { rename.payload("owner", directory, input.copy(renameAvailable = false)) }
            assertFails { rename.payload("owner", directory, input.copy(revoked = true)) }
            assertFails { rename.payload("owner", directory.copy(reviewOnly = true), input) }
            for (bad in listOf(rename.copy(id = created), rename.copy(revision = 3), rename.copy(name = "Studio "),
                rename.copy(name = "abc\n"), rename.copy(name = "a".repeat(101)))) {
                assertFails { bad.payload("owner", directory, input) }
            }
        }
    }

    @Test fun profilePermissionAlongsideReviewAccessLeavesExistingWorkReadOnly() {
        val mixed = index.copy(reviewOnly = true, profileAccess = true)
        val original = CompanyRecord(id, "Studio", 4, false, false, false, listOf("week"),
            listOf(CompanyRecord.Draft("t", "brief", "Prior work", "review")), hasRemaining = true,
            registrationAvailable = true, renameAvailable = true)
        val projected = original.forDirectory(mixed).forDirectory(mixed)
        assertEquals(original.tasks, projected.tasks)
        assertTrue(projected.registrationAvailable && projected.renameAvailable && projected.hasRemaining)
        assertFalse(projected.pauseAvailable)
        assertTrue(projected.draftKinds.isEmpty())
        val rename = CompanyOperation.Rename(id, 4, "Studio East")
        assertEquals(JsonPrimitive("rename"), rename.payload("owner", mixed, projected)["action"])
        assertEquals(JsonPrimitive("create"), CompanyOperation.Create(input).payload("owner", mixed, null)["action"])
        assertFails { rename.payload("owner", mixed, original.copy(renameAvailable = false)) }
        assertFalse(original.copy(registrationAvailable = false).forDirectory(mixed).registrationAvailable)
        for (op in listOf(CompanyOperation.Draft("week"), CompanyOperation.Pause(true),
            CompanyOperation.Review("t", true), CompanyOperation.Review("t", false))) {
            assertFails { op.payload("owner", mixed, original) }
        }
        val previous = mixed.copy(profileAccess = false)
        assertFails { rename.payload("owner", previous, projected) }
        assertFalse(projected.forDirectory(previous).registrationAvailable)
    }

    @Test fun gainingAccessCannotCancelAPlanThroughAnOlderProfilesOnlyDirectory() {
        val limited = index.copy(profilesOnly = true)
        val active = CompanyRecord(id, "Studio", 4, false, false, false, emptyList(), emptyList(), hasRemaining = true)
        val first = active.forDirectory(limited)
        val second = first.forDirectory(limited)
        assertTrue(active.forDirectory(index).hasRemaining)
        assertTrue(active.forDirectory(index).pauseAvailable)
        for (hidden in listOf(first, second)) {
            assertFalse(hidden.hasRemaining)
            assertFalse(hidden.pauseAvailable)
            assertFails { CompanyOperation.Pause(true).payload("owner", limited, hidden) }
        }
        assertFails { CompanyOperation.Pause(true).payload("owner", limited, active) }
    }

    @Test fun createUsesCollectionVersionAndExplicitApprovalWithoutConsentOrPaidWork() = runTest {
        val requests = mutableListOf<JsonObject>()
        var flags = ""
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val response = when (req.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"$env","label":"Fixture"}"""
                "/api/opc" -> {
                    assertEquals("Bearer $token", req.header("Authorization"))
                    assertEquals("9", req.header("X-StartupBot-History-Generation"))
                    val buffer = okio.Buffer()
                    req.body!!.writeTo(buffer)
                    val body = Json.parseToJsonElement(buffer.readUtf8()).jsonObject
                    requests.add(body)
                    when (body.getValue("action").jsonPrimitive.content) {
                        "list" -> """{"version":3,"companies":[{"id":"$id","name":"Studio","revision":5}]$flags}"""
                        "create" -> """{"id":"$created","revision":1,"name":"New","paused":false,"stale":false,"revoked":false,"tasks":[],"available":["week"]}"""
                        else -> error("Unexpected action")
                    }
                }
                else -> error("Unexpected route")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("Fixture")
                .header("Content-Type", "application/json").body(response.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val client = CompanionClient(connection, token, http)
        val save = CompanyOperation.Create(input)
        val result = client.companyOperation(owner, index, null, save) {}
        assertEquals(created, result.id)
        assertEquals(2, requests.size)
        assertNull(requests.first()["paged"])
        assertEquals(3L, requests.last().getValue("version").jsonPrimitive.long)
        val profile = requests.last().getValue("profile").jsonObject
        assertTrue(profile.getValue("approved").jsonPrimitive.boolean)
        assertFalse(profile.getValue("consent").jsonPrimitive.boolean)
        assertEquals("vi", profile.getValue("locale").jsonPrimitive.content)
        assertEquals("Local store", profile.getValue("businessLabel").jsonPrimitive.content)
        requests.clear()
        assertFails { client.companyOperation(owner, index, null, save) { check(requests.isEmpty()) } }
        assertEquals(1, requests.size)
        assertFails { client.companyOperation(owner, index.copy(companies = emptyList()), null, save) {} }
        assertEquals(2, requests.size)
        assertTrue(requests.all { it["action"] == JsonPrimitive("list") })
        requests.clear()
        val mixed = index.copy(reviewOnly = true, profileAccess = true)
        assertFails { client.companyOperation(owner, mixed, null, save) {} }
        flags = ""","reviewOnly":true"""
        assertFails { client.companyOperation(owner, mixed, null, save) {} }
        flags += ""","profileAccess":true"""
        assertEquals(created, client.companyOperation(owner, mixed, null, save) {}.id)
        assertEquals(listOf("list", "list", "list", "create"), requests.map { it.getValue("action").jsonPrimitive.content })
    }
    @Test fun legalDetailsHaveSeparateVersionValidDatesAndNoProfileOrDraftLeakage() {
        val registration = BusinessRegistration("Orchard Legal", "D-101", "Registry", "2024-02-29")
        val details = CompanyRegistration(id, 0, registration)
        val body = registrationPayload("owner", id, details)
        assertEquals("registrationSave", body.getValue("action").jsonPrimitive.content)
        assertEquals(0L, body.getValue("revision").jsonPrimitive.long)
        assertEquals(setOf("legalName", "number", "authority", "issuedOn"), body.getValue("registration").jsonObject.keys)
        assertEquals(JsonNull, registrationPayload("owner", id, CompanyRegistration(id, 1, null))["registration"])
        assertFails { registrationPayload("owner", id, details.copy(registration = null)) }
        assertFails { registrationPayload("owner", created, details) }
        assertFails { registrationPayload("owner", id, details.copy(revision = -1)) }
        assertTrue(BusinessRegistration("Only a name").valid)
        assertEquals("registrationRead", registrationPayload("owner", id, null).getValue("action").jsonPrimitive.content)
        for (bad in listOf(registration.copy(legalName = "  "), registration.copy(number = "X".repeat(81)),
            registration.copy(authority = "x\u200c1"), registration.copy(issuedOn = "2023-02-29"),
            registration.copy(issuedOn = "0000-12-05"), registration.copy(issuedOn = "2024-04-31"))) {
            assertFalse(bad.valid)
            assertFails { registrationPayload("owner", id, details.copy(registration = bad)) }
        }
        val record = CompanyRecord(id, "Orchard", 5, false, false, false, listOf("week"), emptyList(),
            registrationAvailable = true)
        val draft = CompanyOperation.Draft("week").payload("owner", index, record)
        assertEquals(setOf("account", "action", "id", "revision", "kind"), draft.keys)
        val create = CompanyOperation.Create(input).payload("owner", index, null)
        assertFalse("registration" in create.toString())
        assertFalse("legalName" in create.toString())
    }

    @Test fun persianRegistrationAndRenamePermitOnlyLetterSurroundedNonJoiners() {
        val name = "شرکت نرم‌افزاری"
        val details = BusinessRegistration(name, "AB-103", "اداره ثبت شرکت‌ها")
        val record = CompanyRecord(id, "Studio", 4, false, false, false, emptyList(), emptyList(), renameAvailable = true)
        assertTrue(details.valid)
        assertTrue(CompanyOperation.Rename(id, 4, name).validFor(record))
        assertFalse(details.copy(number = "a\u200cb").valid)
        assertFalse(details.copy(legalName = name + "ا".repeat(161 - name.length)).valid)
        for (bad in listOf("\u200cالف", "الف\u200c", "ا\u200c ب", "ا\u200c1", "ا\u200dب", "ا\u202eب")) {
            assertFalse(details.copy(legalName = bad).valid)
            assertFalse(details.copy(authority = bad).valid)
            assertFalse(CompanyOperation.Rename(id, 4, bad).validFor(record))
        }
    }

    @Test fun registrationResponseRequiresEveryFieldAndAnExactRevisionReceipt() {
        val valid = BusinessRegistration("𐐀".repeat(80), "7".repeat(80), "A".repeat(160), "2000-02-29")
        assertTrue(valid.valid)
        assertFalse(valid.copy(legalName = valid.legalName + "A").valid)
        assertFalse(valid.copy(authority = valid.authority + "A").valid)
        assertFalse(valid.copy(issuedOn = "1900-02-29").valid)
        assertFalse(valid.copy(issuedOn = "0200-01-01 ").valid)
        assertTrue(valid.copy(issuedOn = "0001-01-01").valid)
        for (forbidden in listOf("\t", "\n", "\u0000", "\u0085", "\u2028", "\u2029", "\ud800", "\u202e")) {
            assertFalse(valid.copy(number = "A$forbidden").valid)
        }
        val data = BusinessRegistration("Orchard Ltd", "AB-173")
        val change = CompanyRegistration(id, 1, data)
        val saved = change.copy(revision = 2)
        val wire = buildJsonObject {
            put("id", id)
            put("revision", 2)
            put("registration", registrationPayload("owner", id, change).getValue("registration"))
        }
        fun decode(receipt: JsonObject) = registrationResponse(receipt.toString().toByteArray(), id, change)
        assertEquals(saved, decode(wire))
        for (partial in listOf("", wire.toString().dropLast(1))) {
            val lost = assertFailsWith<java.io.IOException> { registrationResponse(partial.toByteArray(), id, change) }
            assertFalse(lost.toString().contains(data.number))
        }
        assertFalse(data.toString().contains("AB-173"))
        for (field in wire.keys) assertFails { decode(JsonObject(wire - field)) }
        val values = wire.getValue("registration").jsonObject
        for (field in values.keys) {
            assertFails { decode(JsonObject(wire + ("registration" to JsonObject(values - field)))) }
        }
        assertFails { decode(JsonObject(wire + ("id" to JsonPrimitive(created)))) }
        assertFails { decode(JsonObject(wire + ("revision" to JsonPrimitive("2")))) }
        assertFails { decode(JsonObject(wire + ("revision" to JsonPrimitive(3)))) }
        assertFails { decode(JsonObject(wire + ("registration" to JsonNull))) }
        assertFails { decode(JsonObject(wire + ("other" to JsonNull))) }
        assertFails { registrationResponse(wire.toString().toByteArray(), created, null) }
        assertFails { registrationResponse(CompanionJson.encodeToJsonElement(change.copy(revision = 0)).toString().toByteArray(), id, null) }
    }

    @Test fun staleHistoryRejectsRegistrationAndRenameWithoutRetryOrGenerationRefresh() = runTest {
        val requests = mutableListOf<JsonObject>()
        val record = CompanyRecord(id, "HQ", 5, false, false, false, emptyList(), emptyList(),
            registrationAvailable = true, renameAvailable = true)
        val client = CompanionClient(connection, token, OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val company = req.url.encodedPath == "/api/opc"
            val answer = if (company) {
                assertEquals("9", req.header("X-StartupBot-History-Generation"))
                val buffer = okio.Buffer()
                req.body!!.writeTo(buffer)
                requests.add(Json.parseToJsonElement(buffer.readUtf8()).jsonObject)
                """{"error":"history_changed"}"""
            } else {
                assertEquals("/.well-known/openmausbot/environment", req.url.encodedPath)
                """{"environmentId":"$env","label":"Fixture"}"""
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(if (company) 409 else 200).message("Fixture")
                .header("Content-Type", "application/json").body(answer.toResponseBody("application/json".toMediaType())).build()
        }.build())
        val change = CompanyRegistration(id, 0, BusinessRegistration("HQ Legal", "AB-1"))
        val rejected = assertFailsWith<APIError.Status> { client.companyRegistration(owner, record, change) {} }
        assertEquals(409, rejected.code)
        assertEquals("history_changed", rejected.serverMessage)
        val rename = CompanyOperation.Rename(id, 5, "HQ corrected")
        assertFailsWith<APIError.Status> { client.companyOperation(owner, index, record, rename) {} }
        assertEquals(listOf("registrationSave", "rename"), requests.map { it.getValue("action").jsonPrimitive.content })
        assertEquals(setOf("action", "account", "id", "revision", "name"), requests.last().keys)
        assertFalse(requests.last().toString().contains("HQ Legal"))
    }

    @Test fun registrationIsPrivateNoStoreSingleUseAndNeverSentToAnUnselectedProfile() = runTest {
        val requests = mutableListOf<JsonObject>()
        val record = CompanyRecord(id, "Orchard", 50, false, false, true, emptyList(), emptyList(),
            registrationAvailable = true)
        val data = BusinessRegistration(" Orchard Legal ", " AB-173 ", " County ", "")
        val client = CompanionClient(connection, token, OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val answer = when (req.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> {
                    assertNull(req.header("Authorization"))
                    """{"environmentId":"$env","label":"Fixture"}"""
                }
                "/api/opc" -> {
                    assertEquals("Bearer $token", req.header("Authorization"))
                    assertEquals("9", req.header("X-StartupBot-History-Generation"))
                    assertEquals("no-store", req.header("Cache-Control"))
                    assertTrue(req.body!!.isOneShot())
                    val buffer = okio.Buffer()
                    req.body!!.writeTo(buffer)
                    val body = Json.parseToJsonElement(buffer.readUtf8()).jsonObject
                    requests.add(body)
                    buildJsonObject {
                        put("id", id)
                        put("revision", requests.size - 1L)
                        put("registration", body["registration"] ?: JsonNull)
                    }.toString()
                }
                else -> error("Unexpected route")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("Fixture")
                .header("Content-Type", "application/json").body(answer.toResponseBody("application/json".toMediaType())).build()
        }.build())
        val read = client.companyRegistration(owner, record.copy(paused = true), null) {}
        assertEquals(CompanyRegistration(id, 0, null), read)
        val change = read.copy(registration = data)
        val save = client.companyRegistration(owner, record, change) {}
        assertEquals(CompanyRegistration(id, 1, data.normalized), save)
        val delete = client.companyRegistration(owner, record, save.copy(registration = null)) {}
        assertEquals(CompanyRegistration(id, 2, null), delete)
        assertEquals(setOf("action", "id", "account"), requests.first().keys)
        assertEquals(listOf("registrationRead", "registrationSave", "registrationSave"),
            requests.map { it.getValue("action").jsonPrimitive.content })
        assertEquals(listOf(0L, 1L), requests.drop(1).map { it.getValue("revision").jsonPrimitive.long })
        assertEquals(setOf("legalName", "number", "authority", "issuedOn"), requests[1].getValue("registration").jsonObject.keys)
        assertEquals(JsonNull, requests.last()["registration"])
        assertTrue(requests.all { it["id"] == JsonPrimitive(id) && it["account"] == JsonPrimitive("owner") })
        assertFails { client.companyRegistration(owner, record.copy(paused = true), change) {} }
        assertFails { client.companyRegistration(owner, record.copy(registrationAvailable = false), null) {} }
        assertFails { client.companyRegistration(owner, record.copy(revoked = true), null) {} }
        assertFails { client.companyRegistration(owner, record.copy(id = created), change) {} }
        assertFails { client.companyRegistration(owner, record, change) { error("Closed before dispatch") } }
        assertEquals(3, requests.size)
    }
}
