// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.dictation

import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.openmausbot.companion.core.Dictation
import com.openmausbot.companion.ui.ChatComposerDraft
import com.openmausbot.companion.ui.ChatDraftHolder
import androidx.compose.runtime.mutableStateOf
import com.openmausbot.companion.ui.MicPermissionController
import com.openmausbot.companion.ui.PhoneMicPermission
import com.openmausbot.companion.ui.PhoneDraftDictation
import com.openmausbot.companion.ui.PhoneDraftModel
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertNotEquals


class SpeechDictationTest {

    @Test
    fun inboxDictationDoesNotResetOrOverwriteTheMountedHomeDraft() = runBlocking {
        val fake = FakeEngineFactory()
        val dictation = newDictation(fake, granted = true)
        val home = ChatComposerDraft("home", ChatDraftHolder(), initialSaveable = "")
        val inbox = MutableStateFlow("")
        val collector = launch(Dispatchers.Unconfined) {
            dictation.transcript.drop(1).collect { words ->
                home.onDictation(Dictation.draft(dictation.base, words))
            }
        }
        try {
            dictation.toggle(capturing = "first")
            assertFalse(dictation.startIsolated(inbox))
            fake.engine!!.listener!!.onFinal("note")
            assertEquals("first note", home.text)
            home.onTypedChange("")
            home.onTypedChange("keep this draft")
            val revision = home.editRevision

            assertTrue(dictation.startIsolated(inbox))
            val listener = fake.engine!!.listener!!
            listener.onPartial("inbox")
            assertEquals("inbox", inbox.value)
            listener.onFinal("inbox message")
            assertEquals("inbox message", inbox.value)
            assertEquals("keep this draft", home.text)
            assertEquals(home.text, home.saveableValue)
            assertFalse(home.contaminated)
            assertEquals(revision, home.editRevision)

            dictation.toggle(capturing = home.text)
            listener.onPartial("late inbox words")
            assertEquals("keep this draft", home.text)
            fake.engine!!.listener!!.onFinal("here")
            assertEquals("keep this draft here", home.text)
            assertEquals("inbox message", inbox.value)
        } finally {
            collector.cancel()
        }
    }

    @Test
    fun inboxFinishWaitsForFinalOnlyResultAndCancelDropsItAcrossRooms() {
        val fake = FakeEngineFactory()
        val timeouts = mutableListOf<() -> Unit>()
        val engine = newDictation(fake, granted = true, timeouts = timeouts)
        val inbox = MutableStateFlow("")
        assertTrue(engine.startIsolated(inbox))
        val recognizer = fake.engine!!
        engine.finishIsolated(inbox)
        engine.finishIsolated(inbox)
        assertEquals(1, recognizer.finishes)
        assertEquals(0, recognizer.cancels)
        assertTrue(engine.ownsCapture(inbox))
        recognizer.listener!!.onFinal("received after stop")
        assertEquals("received after stop", inbox.value)
        assertFalse(engine.ownsCapture(inbox))

        assertTrue(engine.startIsolated(inbox))
        val oldRoom = fake.engine!!.listener!!
        engine.finishIsolated(inbox)
        engine.cancelIsolated(inbox)
        assertTrue(engine.startIsolated(inbox))
        engine.finishIsolated(inbox)
        oldRoom.onFinal("old room")
        timeouts.take(2).forEach { it() }
        assertTrue(engine.ownsCapture(inbox))
        assertEquals("", inbox.value)
        timeouts.last().invoke()
        assertFalse(engine.ownsCapture(inbox))
        assertEquals("", engine.transcript.value)
    }

    @Test
    fun directProviderDictationOnlyFillsTheCurrentDraftAndStopsOnRevocation() {
        val fake = FakeEngineFactory()
        val engine = newDictation(fake, granted = true)
        val draft = PhoneDraftModel.Draft(Any(), "fixture", 1L)
        draft.text.value = "keep"
        var granted = true
        var current = true
        val mic = PhoneDraftDictation(engine, draft.text) { granted }
        mic.start { current }
        mic.finish()
        assertTrue(mic.active)
        assertEquals(1, fake.engine!!.finishes)
        fake.engine!!.listener!!.onFinal("these words")
        mic.update()
        assertFalse(mic.active)
        assertEquals("keep these words", draft.text.value)
        assertEquals("", engine.transcript.value)
        assertTrue(draft.transcript.value.visible.isEmpty())
        assertFalse(draft.sending)

        mic.start { current }
        val stale = fake.engine!!.listener!!
        current = false
        stale.onPartial("old provider")
        mic.update()
        assertFalse(engine.locksComposer())
        assertEquals("keep these words", draft.text.value)
        current = true
        mic.start { current }
        granted = false
        mic.update()
        assertEquals(SpeechDictation.MIC_DENIED_MESSAGE, mic.error)
        assertFalse(engine.locksComposer())
        val inbox = MutableStateFlow("")
        assertTrue(engine.startIsolated(inbox))
        mic.cancel()
        stale.onFinal("stale")
        fake.engine!!.listener!!.onFinal("inbox only")
        assertEquals("inbox only", inbox.value)
        assertEquals("keep these words", draft.text.value)
    }

    @Test
    fun typedTextIsPreservedAcrossADictationSession() {
        val fake = FakeEngineFactory()
        val dictation = newDictation(fake, granted = true)
        dictation.toggle(capturing = "please look")

        assertTrue(dictation.isListening.value)
        assertEquals("please look", dictation.base)
        assertEquals("", dictation.transcript.value)

        fake.engine!!.listener!!.onPartial("at the logs")
        assertEquals(
            "please look at the logs",
            Dictation.draft(base = dictation.base, transcript = dictation.transcript.value),
        )

        fake.engine!!.listener!!.onPartial("at the logs again")
        assertEquals(
            "please look at the logs again",
            Dictation.draft(base = dictation.base, transcript = dictation.transcript.value),
        )
        assertEquals("please look", dictation.base)
    }

    @Test
    fun partialsReplaceRatherThanStack() {
        val fake = FakeEngineFactory()
        val dictation = newDictation(fake, granted = true)
        dictation.toggle(capturing = "please")
        fake.engine!!.listener!!.onPartial("look")
        fake.engine!!.listener!!.onPartial("look at the logs")
        assertEquals("look at the logs", dictation.transcript.value)
        assertEquals(
            "please look at the logs",
            Dictation.draft(base = dictation.base, transcript = dictation.transcript.value),
        )
    }

    @Test
    fun lateCallbackFromStaleGenerationIsDiscarded() {
        val fake = FakeEngineFactory()
        val dictation = newDictation(fake, granted = true)
        dictation.toggle(capturing = "one")
        val first = fake.engine!!.listener!!
        dictation.stop()

        dictation.toggle(capturing = "two")
        assertEquals("two", dictation.base)
        assertEquals("", dictation.transcript.value)

        first.onPartial("should not land")
        assertEquals("", dictation.transcript.value)
        assertEquals("two", dictation.base)
        assertTrue(dictation.isListening.value)
    }

    @Test
    fun stopOnLeavingTheScreenViaUnbind() {
        val fake = FakeEngineFactory()
        val dictation = newDictation(fake, granted = true)
        val screen = TestOwner()
        screen.registry.currentState = Lifecycle.State.RESUMED
        dictation.bind(screen)
        dictation.toggle(capturing = "bye")
        assertTrue(dictation.isListening.value)

        dictation.unbind(screen)
        assertFalse(dictation.isListening.value)
        assertEquals(1, fake.engine!!.cancels)
        assertEquals(1, fake.engine!!.destroys)
    }

    @Test
    fun stopOnBackgroundViaBoundLifecycleOnStop() {
        val fake = FakeEngineFactory()
        val dictation = newDictation(fake, granted = true)
        val screen = TestOwner()
        screen.registry.currentState = Lifecycle.State.RESUMED
        dictation.bind(screen)
        dictation.toggle(capturing = "bg")
        assertTrue(dictation.isListening.value)

        screen.registry.handleLifecycleEvent(Lifecycle.Event.ON_PAUSE)
        screen.registry.handleLifecycleEvent(Lifecycle.Event.ON_STOP)
        assertFalse(dictation.isListening.value)
    }

    @Test
    fun stopOnAudioInterruption() {
        val fake = FakeEngineFactory()
        val focus = FakeFocus(grant = true)
        val dictation = SpeechDictation(
            engineFactory = fake,
            hasRecordAudio = { true },
            requestRecordAudio = { it(true) },
            focus = focus,
            preferredLanguages = { listOf("en-US") },
            currentLocale = { Locale.US },
            postMain = { it() },
        )
        dictation.toggle(capturing = "interrupt")
        assertTrue(dictation.isListening.value)
        focus.interrupt!!()
        assertFalse(dictation.isListening.value)
    }

    @Test
    fun staleAudioInterruptionDoesNotStopNewerSession() {
        val fake = FakeEngineFactory()
        val focus = FakeFocus(grant = true)
        val deferred = CopyOnWriteArrayList<() -> Unit>()
        val dictation = SpeechDictation(
            engineFactory = fake,
            hasRecordAudio = { true },
            requestRecordAudio = { it(true) },
            focus = focus,
            preferredLanguages = { listOf("en-US") },
            currentLocale = { Locale.US },
            postMain = { block -> deferred += block },
        )
        dictation.toggle(capturing = "A")
        assertTrue(dictation.isListening.value)
        val interruptA = focus.interrupt!!
        interruptA()
        assertEquals(1, deferred.size)

        dictation.stop()
        val pending = deferred.toList()
        deferred.clear()
        pending.forEach { it() }

        dictation.toggle(capturing = "B")
        while (deferred.isNotEmpty()) {
            val batch = deferred.toList()
            deferred.clear()
            batch.forEach { it() }
        }
        assertTrue(dictation.isListening.value)
        assertEquals("B", dictation.base)

        interruptA()
        while (deferred.isNotEmpty()) {
            val batch = deferred.toList()
            deferred.clear()
            batch.forEach { it() }
        }
        assertTrue(dictation.isListening.value, "stale interruption stopped B")
        assertEquals("B", dictation.base)
    }

    @Test
    fun deniedPermissionSurfacesInline() {
        val fake = FakeEngineFactory()
        var asked = false
        val dictation = SpeechDictation(
            engineFactory = fake,
            hasRecordAudio = { false },
            requestRecordAudio = { callback ->
                asked = true
                callback(false)
            },
            focus = FakeFocus(grant = true),
            preferredLanguages = { listOf("en-US") },
            currentLocale = { Locale.US },
            postMain = { it() },
        )
        dictation.toggle(capturing = "hello")
        assertTrue(asked)
        assertFalse(dictation.isListening.value)
        assertFalse(dictation.isStarting.value)
        assertEquals(SpeechDictation.MIC_DENIED_MESSAGE, dictation.error.value)
        assertEquals(0, fake.created)
    }

    @Test
    fun recognizerFailureSurfacesInline() {
        val fake = FakeEngineFactory()
        val dictation = newDictation(fake, granted = true)
        dictation.toggle(capturing = "hello")
        fake.engine!!.listener!!.onError(SpeechEngine.ErrorKind.FAILED)
        assertFalse(dictation.isListening.value)
        assertEquals(SpeechDictation.TRANSCRIBE_FAILED_MESSAGE, dictation.error.value)
    }

    @Test
    fun missingRecognizerSurfacesLanguageCopy() {
        val dictation = SpeechDictation(
            engineFactory = SpeechEngineFactory { emptyList() },
            hasRecordAudio = { true },
            requestRecordAudio = { it(true) },
            focus = FakeFocus(grant = true),
            preferredLanguages = { listOf("en-US") },
            currentLocale = { Locale.US },
            postMain = { it() },
        )
        dictation.toggle(capturing = "hello")
        assertEquals(SpeechDictation.NO_RECOGNIZER_MESSAGE, dictation.error.value)
        assertFalse(dictation.isStarting.value)
    }

    @Test
    fun cancelBeforeMainDispatchDoesNotShowOrReplaceAPermissionRequest() {
        val posted = mutableListOf<() -> Unit>()
        val requests = mutableListOf<(Boolean) -> Unit>()
        val fake = FakeEngineFactory()
        val dictation = SpeechDictation(
            engineFactory = fake, hasRecordAudio = { false }, requestRecordAudio = { requests.add(it) },
            focus = FakeFocus(true), preferredLanguages = { listOf("vi-VN") }, currentLocale = { Locale.US },
            postMain = { posted.add(it) },
        )
        val inbox = MutableStateFlow("")
        assertTrue(dictation.startIsolated(inbox))
        dictation.cancelIsolated(inbox)
        dictation.toggle("new")
        posted.forEach { it() }
        requests.single()(true)
        assertEquals(1, fake.created)
        assertTrue(dictation.isListening.value)
        assertEquals("new", dictation.base)
        dictation.stop()
    }

    @Test
    fun focusLossFromRejectedLocalEngineCannotStopItsReplacement() {
        val system = FakeEngineFactory()
        val local = FakeEngine(true)
        val focus = FakeFocus(true)
        val dictation = newDictation(system, true, streaming = local, focus = focus)
        dictation.toggle("keep")
        val lost = focus.interrupt!!
        local.listener!!.onError(SpeechEngine.ErrorKind.FAILED)
        lost()
        assertTrue(dictation.isListening.value)
        assertEquals(0, system.engine!!.cancels)
        focus.interrupt!!()
        assertFalse(dictation.isListening.value)
        assertEquals(1, system.engine!!.cancels)
    }

    @Test
    fun leavingChatDoesNotCancelTheInboxOwnerButBackgroundingDoes() {
        val dictation = newDictation(FakeEngineFactory(), true)
        val chat = TestOwner().apply { registry.currentState = Lifecycle.State.RESUMED }
        val next = TestOwner().apply { registry.currentState = Lifecycle.State.RESUMED }
        val inbox = MutableStateFlow("")
        dictation.bind(chat)
        assertTrue(dictation.startIsolated(inbox))
        dictation.unbind(chat)
        assertTrue(dictation.ownsCapture(inbox))
        dictation.bind(chat)
        dictation.bind(next)
        assertTrue(dictation.ownsCapture(inbox))
        next.registry.handleLifecycleEvent(Lifecycle.Event.ON_PAUSE)
        next.registry.handleLifecycleEvent(Lifecycle.Event.ON_STOP)
        assertFalse(dictation.ownsCapture(inbox))
    }

    @Test
    fun failedMicrophoneStartReleasesBeforeFallbackAndSuccessTransfersOwnership() {
        for (mode in listOf("throws", "idle", "recording")) {
            val events = mutableListOf<String>()
            try {
                val mic = startMicrophone("mic", {
                    if (mode == "throws") error("start failed")
                    mode == "recording"
                }, { events.add("release $it") })
                events.add("read $mic")
            } catch (_: IllegalStateException) {
                events.add("fallback")
            }
            assertEquals(if (mode == "recording") listOf("read mic") else listOf("release mic", "fallback"), events)
        }
    }

    @Test
    fun permissionResultIsConsumedOnlyForTheOriginalVisibleDraft() {
        for (case in listOf("granted", "denied", "background", "edited", "revoked", "replaced", "consent")) {
            val fake = FakeEngineFactory()
            val dictation = newDictation(fake, true)
            val draft = mutableStateOf("keep")
            fun composer() = PhoneDraftDictation(dictation, draft) { true }
            val request = PhoneMicPermission()
            val permission = MicPermissionController({ false }) {}
            request.ask(composer(), permission)
            assertTrue(request.waiting)
            assertFalse(dictation.locksComposer())
            if (case == "background") request.cancel()
            if (case == "edited") draft.value = "changed"
            permission.onResult(case != "denied")
            assertEquals(0, fake.created)
            val resumed = if (case == "replaced") PhoneDraftDictation(dictation, mutableStateOf("keep")) { true } else composer()
            request.resume(resumed, { case != "revoked" }) { case != "consent" }
            assertFalse(request.waiting)
            assertEquals(case == "granted", resumed.active, case)
            if (case == "denied" || case == "revoked") assertEquals(SpeechDictation.MIC_DENIED_MESSAGE, resumed.error)
            resumed.cancel()
            request.resume(resumed, { true }) { true }
            assertEquals(if (case == "granted") 1 else 0, fake.created, case)
            assertEquals(if (case == "edited") "changed" else "keep", draft.value)
        }
    }

    @Test
    fun overlappingPermissionRequestsDoNotDisplaceTheFirstCallback() {
        var launches = 0
        val permission = MicPermissionController({ false }) { launches++ }
        val callbacks = mutableListOf<String>()
        permission.ensure { callbacks.add("first $it") }
        permission.ensure { callbacks.add("second $it") }
        permission.onResult(true)
        permission.onResult(false)
        assertEquals(1, launches)
        assertEquals(listOf("second false", "first true"), callbacks)
    }

    @Test
    fun permissionResultAfterCancelIsDiscarded() {
        val fake = FakeEngineFactory()
        val pending = CopyOnWriteArrayList<(Boolean) -> Unit>()
        val dictation = SpeechDictation(
            engineFactory = fake,
            hasRecordAudio = { false },
            requestRecordAudio = { callback -> pending += callback },
            focus = FakeFocus(grant = true),
            preferredLanguages = { listOf("en-US") },
            currentLocale = { Locale.US },
            postMain = { it() },
        )
        dictation.toggle(capturing = "race")
        assertTrue(dictation.isStarting.value)
        dictation.stop()
        assertFalse(dictation.isStarting.value)
        pending.single().invoke(true)
        assertFalse(dictation.isListening.value)
        assertEquals(0, fake.created)
        assertNull(dictation.error.value)
    }

    @Test
    fun locksComposerWhileStartingAndListening() {
        val fake = FakeEngineFactory()
        val pending = CopyOnWriteArrayList<(Boolean) -> Unit>()
        val dictation = SpeechDictation(
            engineFactory = fake,
            hasRecordAudio = { false },
            requestRecordAudio = { callback -> pending += callback },
            focus = FakeFocus(grant = true),
            preferredLanguages = { listOf("en-US") },
            currentLocale = { Locale.US },
            postMain = { it() },
        )
        dictation.toggle(capturing = "lock")
        assertTrue(dictation.isStarting.value)
        assertTrue(dictation.locksComposer())
        pending.single().invoke(true)
        assertTrue(dictation.isListening.value)
        assertTrue(dictation.locksComposer())
        dictation.stop()
        assertFalse(dictation.locksComposer())
    }

    @Test
    fun defaultFallbackDoesNotForcePreferOffline() {
        val fake = FakeEngineFactory(isOnDevice = false)
        val dictation = newDictation(fake, granted = true)
        dictation.toggle(capturing = "network ok")
        assertFalse(fake.engine!!.lastRequest!!.preferOffline)
    }

    @Test
    fun onDeviceEngineDoesNotNeedPreferOfflineHint() {
        val fake = FakeEngineFactory(isOnDevice = true)
        val dictation = newDictation(fake, granted = true)
        dictation.toggle(capturing = "local")
        assertFalse(fake.engine!!.lastRequest!!.preferOffline)
    }

    @Test
    fun onDeviceOpenFailureDegradesToDefaultRecognizer() {
        val fake = FakeEngineFactory(
            FakeEngineFactory.OpenerSpec(isOnDevice = true, failOpen = true),
            FakeEngineFactory.OpenerSpec(isOnDevice = false),
        )
        val dictation = newDictation(fake, granted = true)
        dictation.toggle(capturing = "degrade open")
        assertTrue(dictation.isListening.value)
        assertEquals(1, fake.created)
        assertFalse(fake.engine!!.isOnDevice)
        assertEquals("en-US", fake.engine!!.lastRequest!!.languageTag)
    }

    @Test
    fun onDeviceStartFailureDegradesToDefaultRecognizer() {
        val fake = FakeEngineFactory(
            FakeEngineFactory.OpenerSpec(isOnDevice = true, failStart = true),
            FakeEngineFactory.OpenerSpec(isOnDevice = false),
        )
        val dictation = newDictation(fake, granted = true)
        dictation.toggle(capturing = "degrade start")
        assertTrue(dictation.isListening.value)
        assertEquals(2, fake.created)
        assertFalse(fake.engine!!.isOnDevice)
    }

    @Test
    fun onDeviceAsyncFailureDegradesToDefaultRecognizer() {
        val fake = FakeEngineFactory(
            FakeEngineFactory.OpenerSpec(isOnDevice = true),
            FakeEngineFactory.OpenerSpec(isOnDevice = false),
        )
        val dictation = newDictation(fake, granted = true)
        dictation.toggle(capturing = "degrade async")
        assertTrue(fake.engine!!.isOnDevice)
        fake.engine!!.listener!!.onError(SpeechEngine.ErrorKind.FAILED)
        assertTrue(dictation.isListening.value)
        assertEquals(2, fake.created)
        assertFalse(fake.engine!!.isOnDevice)
        assertNull(dictation.error.value)
    }

    @Test
    fun languageErrorWalksLocaleCandidatesThenFallsBack() {
        val fake = FakeEngineFactory(
            FakeEngineFactory.OpenerSpec(isOnDevice = true),
            FakeEngineFactory.OpenerSpec(isOnDevice = false),
        )
        val dictation = SpeechDictation(
            engineFactory = fake,
            hasRecordAudio = { true },
            requestRecordAudio = { it(true) },
            focus = FakeFocus(grant = true),
            preferredLanguages = { listOf("pt-BR", "es-ES") },
            currentLocale = { Locale.FRANCE },
            postMain = { it() },
        )
        dictation.toggle(capturing = "locales")
        assertEquals("pt-BR", fake.engine!!.lastRequest!!.languageTag)

        fake.engine!!.listener!!.onError(SpeechEngine.ErrorKind.LANGUAGE)
        assertEquals("es-ES", fake.engine!!.lastRequest!!.languageTag)
        assertTrue(dictation.isListening.value)

        fake.engine!!.listener!!.onError(SpeechEngine.ErrorKind.LANGUAGE)
        assertEquals("fr-FR", fake.engine!!.lastRequest!!.languageTag)

        fake.engine!!.listener!!.onError(SpeechEngine.ErrorKind.LANGUAGE)
        assertEquals("en-US", fake.engine!!.lastRequest!!.languageTag)

        fake.engine!!.listener!!.onError(SpeechEngine.ErrorKind.LANGUAGE)
        assertFalse(fake.engine!!.isOnDevice)
        assertEquals("pt-BR", fake.engine!!.lastRequest!!.languageTag)
        assertTrue(dictation.isListening.value)
    }

    @Test
    fun finalResultStopsListening() {
        val fake = FakeEngineFactory()
        val dictation = newDictation(fake, granted = true)
        dictation.toggle(capturing = "base")
        fake.engine!!.listener!!.onFinal("done")
        assertEquals("done", dictation.transcript.value)
        assertFalse(dictation.isListening.value)
    }

    @Test
    fun generationBumpsAcrossStopAndRestart() {
        val fake = FakeEngineFactory()
        val dictation = newDictation(fake, granted = true)
        dictation.toggle(capturing = "a")
        val firstEngine = fake.engine!!
        dictation.stop()
        dictation.toggle(capturing = "b")
        assertNotEquals(firstEngine, fake.engine)
        assertEquals(1, firstEngine.destroys)
    }

    @Test
    fun unbindClearsStickyErrorSoNextConversationStartsClean() {
        val fake = FakeEngineFactory()
        val dictation = newDictation(fake, granted = true)
        val screenA = TestOwner()
        screenA.registry.currentState = Lifecycle.State.RESUMED
        dictation.bind(screenA)
        dictation.toggle(capturing = "A")
        fake.engine!!.listener!!.onError(SpeechEngine.ErrorKind.FAILED)
        assertEquals(SpeechDictation.TRANSCRIBE_FAILED_MESSAGE, dictation.error.value)

        dictation.unbind(screenA)
        assertNull(dictation.error.value)

        val screenB = TestOwner()
        screenB.registry.currentState = Lifecycle.State.RESUMED
        dictation.bind(screenB)
        assertNull(dictation.error.value)
    }

    @Test
    fun closingDrainsAShortReadAndAcceptsTheRecorderStopSignal() {
        val data = byteArrayOf(4, 2, 1, 0)
        assertTrue(microphoneFrame(data, 2, true)!!.contentEquals(byteArrayOf(4, 2)))
        assertNull(microphoneFrame(data, 0, true))
        assertNull(microphoneFrame(data, -3, true))
        assertTrue(runCatching { microphoneFrame(data, -3, false) }.isFailure)
    }

    @Test
    fun tinyReplacesHypothesesAndFinishesWithoutStartingTheSystemRecognizer() {
        val system = FakeEngineFactory()
        val capture = FakeEngine(true)
        val dictation = newDictation(system, true, streaming = capture)
        dictation.toggle("keep")
        assertTrue(dictation.isStarting.value)
        capture.listener!!.onReady()
        assertTrue(dictation.isListening.value)
        capture.listener!!.onPartial("mở sai")
        capture.listener!!.onPartial("mở GitHub")
        assertEquals("mở GitHub", dictation.transcript.value)
        dictation.toggle("")
        assertEquals(1, capture.finishes)
        capture.listener!!.onFinal("Mở GitHub.")
        assertEquals("Mở GitHub.", dictation.transcript.value)
        assertEquals(0, system.created)
    }

    @Test
    fun unavailablePackKeepsTheFirstLocaleAndIgnoresLateTinyEvents() {
        val system = FakeEngineFactory()
        val capture = FakeEngine(true)
        val dictation = newDictation(system, true, streaming = capture)
        dictation.toggle("draft")
        val late = capture.listener!!
        late.onError(SpeechEngine.ErrorKind.FAILED)
        assertEquals("en-US", system.engine!!.lastRequest!!.languageTag)
        late.onPartial("stale")
        assertEquals("", dictation.transcript.value)
        system.engine!!.listener!!.onFinal("fresh")
        assertEquals("fresh", dictation.transcript.value)
    }

    @Test
    fun leavingInboxCancelsOnlyItsOwnPendingOrActiveCapture() {
        for (ready in listOf(false, true)) {
            val system = FakeEngineFactory()
            val capture = FakeEngine(true)
            val mic = newDictation(system, true, streaming = capture, language = "vi")
            val inbox = MutableStateFlow("")
            assertTrue(mic.startIsolated(inbox))
            val late = capture.listener!!
            if (ready) late.onReady()
            assertTrue(mic.ownsCapture(inbox))
            mic.cancelIsolated(inbox)
            assertFalse(mic.locksComposer())
            assertEquals(1, capture.cancels)
            mic.toggle("home")
            mic.cancelIsolated(inbox)
            late.onReady()
            late.onPartial("stale")
            late.onError(SpeechEngine.ErrorKind.FAILED)
            assertTrue(mic.isStarting.value)
            assertEquals("", inbox.value)
            assertEquals("", mic.transcript.value)
            assertEquals(0, system.created)
            mic.stop()
        }
    }

    @Test
    fun explicitTinyLanguageIsRetainedOnSystemFallback() {
        val system = FakeEngineFactory()
        val capture = FakeEngine(true)
        val dictation = newDictation(system, true, streaming = capture, language = "sr-latn")
        dictation.toggle("draft")
        assertEquals("sr-Latn", capture.lastRequest!!.languageTag)
        capture.listener!!.onError(SpeechEngine.ErrorKind.FAILED)
        assertEquals("sr-Latn", system.engine!!.lastRequest!!.languageTag)
        dictation.stop()
    }

    private fun newDictation(
        fake: FakeEngineFactory,
        granted: Boolean,
        timeouts: MutableList<() -> Unit> = mutableListOf(),
        streaming: FakeEngine? = null,
        language: String? = null,
        focus: FakeFocus = FakeFocus(true),
    ): SpeechDictation = SpeechDictation(
        localLanguage = { language },
        localOpener = { streaming?.let { active ->
            EngineOpener(true) { object : StreamingDictation, SpeechEngine by active {} }
        } },
        engineFactory = fake,
        hasRecordAudio = { granted },
        requestRecordAudio = { it(granted) },
        focus = focus,
        preferredLanguages = { listOf("en-US") },
        currentLocale = { Locale.US },
        postMain = { it() },
        postDelayed = { delay, block ->
            assertTrue(delay in 1L..8_000L)
            timeouts.add(block)
        },
    )

    private class TestOwner : LifecycleOwner {
        val registry = LifecycleRegistry.createUnsafe(this)
        override val lifecycle: Lifecycle get() = registry
    }

    private class FakeEngineFactory(
        private vararg val specs: OpenerSpec,
    ) : SpeechEngineFactory {
        constructor(isOnDevice: Boolean = false) : this(OpenerSpec(isOnDevice = isOnDevice))

        data class OpenerSpec(
            val isOnDevice: Boolean = false,
            val failOpen: Boolean = false,
            val failStart: Boolean = false,
        )

        private val engines = mutableListOf<FakeEngine>()

        val created: Int get() = engines.size
        val engine: FakeEngine? get() = engines.lastOrNull()

        override fun openers(): List<EngineOpener> {
            val list = specs.toList().ifEmpty { listOf(OpenerSpec()) }
            return list.map { spec ->
                EngineOpener(isOnDevice = spec.isOnDevice) {
                    if (spec.failOpen) error("open failed")
                    FakeEngine(isOnDevice = spec.isOnDevice, failStart = spec.failStart)
                        .also { engines += it }
                }
            }
        }
    }

    private class FakeEngine(
        override val isOnDevice: Boolean,
        private val failStart: Boolean = false,
    ) : SpeechEngine {
        var listener: SpeechEngine.Listener? = null
            private set
        var lastRequest: RecognitionRequest? = null
            private set
        var cancels = 0
            private set
        var finishes = 0
            private set
        var destroys = 0
            private set

        override fun start(request: RecognitionRequest, listener: SpeechEngine.Listener) {
            if (failStart) error("start failed")
            lastRequest = request
            this.listener = listener
        }

        override fun finish() { finishes += 1 }

        override fun cancel() {
            cancels += 1
        }

        override fun destroy() {
            destroys += 1
            listener = null
        }
    }

    private class FakeFocus(
        private val grant: Boolean,
    ) : DictationAudioFocus {
        var interrupt: (() -> Unit)? = null
            private set
        var abandons = 0
            private set

        override fun request(onInterrupted: () -> Unit): Boolean {
            interrupt = onInterrupted
            return grant
        }

        override fun abandon() {
            abandons += 1
            interrupt = null
        }
    }
}

class SpeechDictationTurnTest {
    private var now = 0L
    private val scheduled = ArrayDeque<() -> Unit>()

    private fun newDictation(fake: TurnFakeFactory): SpeechDictation = SpeechDictation(
        engineFactory = fake,
        hasRecordAudio = { true },
        requestRecordAudio = { it(true) },
        focus = object : DictationAudioFocus {
            override fun request(onInterrupted: () -> Unit): Boolean = true
            override fun abandon() = Unit
        },
        preferredLanguages = { listOf("en-US") },
        currentLocale = { Locale.US },
        postMain = { it() },
        postDelayed = { _, block -> scheduled.addLast(block) },
        clock = { now },
    )

    private fun tick(millis: Long) {
        now += millis
        val due = scheduled.toList()
        scheduled.clear()
        due.forEach { it() }
    }

    @Test
    fun theTurnEndsAGapAfterTheTranscriptLastChanged() {
        val fake = TurnFakeFactory()
        val dictation = newDictation(fake)
        val turns = mutableListOf<String>()
        dictation.listenForTurn(850) { turns += it }
        assertTrue(dictation.isListening.value)

        fake.listener!!.onPartial("read the")
        tick(500)
        fake.listener!!.onPartial("read the logs")
        tick(500)
        assertTrue(turns.isEmpty())
        fake.listener!!.onPartial("read the logs")
        tick(400)
        assertEquals(listOf("read the logs"), turns)
        assertFalse(dictation.isListening.value)
    }

    @Test
    fun anEmptyTurnNeverEndsOnTheTimer() {
        val fake = TurnFakeFactory()
        val dictation = newDictation(fake)
        val turns = mutableListOf<String>()
        dictation.listenForTurn(850) { turns += it }
        tick(5_000)
        tick(5_000)
        assertTrue(turns.isEmpty())
        assertTrue(dictation.isListening.value)
    }

    @Test
    fun theRecognizersFinalEndsTheTurnAtOnce() {
        val fake = TurnFakeFactory()
        val dictation = newDictation(fake)
        val turns = mutableListOf<String>()
        dictation.listenForTurn(850) { turns += it }
        fake.listener!!.onPartial("hello")
        fake.listener!!.onFinal("hello there")
        assertEquals(listOf("hello there"), turns)
        assertFalse(dictation.isListening.value)
    }

    @Test
    fun silenceTheRecognizerGaveUpOnIsAnEmptyTurnNotAFailure() {
        val fake = TurnFakeFactory()
        val dictation = newDictation(fake)
        val turns = mutableListOf<String>()
        dictation.listenForTurn(850) { turns += it }
        fake.listener!!.onError(SpeechEngine.ErrorKind.FAILED)
        assertEquals(listOf(""), turns)
        assertNull(dictation.error.value)
    }

    @Test
    fun stoppingAnyOtherWayEndsTheTurnWithoutACallback() {
        val fake = TurnFakeFactory()
        val dictation = newDictation(fake)
        val turns = mutableListOf<String>()
        dictation.listenForTurn(850) { turns += it }
        fake.listener!!.onPartial("hello")
        dictation.stop()
        tick(2_000)
        assertTrue(turns.isEmpty())
        dictation.toggle(capturing = "")
        fake.listener!!.onPartial("typed")
        tick(2_000)
        assertTrue(turns.isEmpty())
        assertTrue(dictation.isListening.value)
    }

    private class TurnFakeFactory : SpeechEngineFactory {
        var listener: SpeechEngine.Listener? = null
        override fun openers(): List<EngineOpener> = listOf(
            EngineOpener(isOnDevice = false) {
                object : SpeechEngine {
                    override val isOnDevice: Boolean = false
                    override fun start(request: RecognitionRequest, listener: SpeechEngine.Listener) {
                        this@TurnFakeFactory.listener = listener
                    }
                    override fun finish() = Unit
                    override fun cancel() = Unit
                    override fun destroy() = Unit
                }
            },
        )
    }
}
