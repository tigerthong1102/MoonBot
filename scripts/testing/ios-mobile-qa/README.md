# Standalone iOS fixture over loopback HTTPS

Use a checkout with its locked Node dependencies, a Node version supporting node:sqlite and native TypeScript, OpenSSL with req -addext, Python 3, and XcodeGen. From the checkout root run:

    scripts/testing/ios-mobile-qa/prepare.sh 39487

Wait for “Fixture ready”. The script prints a temporary iOS checkout copied from Git HEAD. Its Debug simulator build alone can validate the per-run root for 127.0.0.1 on the selected port. The simulator and Mac trust stores stay untouched. Ctrl-C stops the fixture and removes its generated keys and temporary source checkout. Use synthetic input only.

To check transport, login, chat, Today, reminders and excerpts without starting a simulator, substitute the temporary directory printed above:

    python3 scripts/testing/ios-mobile-qa/probe.py 39487 /path/to/temporary/ca.pem

For native UI testing, choose a dedicated disposable QA simulator and wait for any other build to finish. In the **temporary ios directory** generate and build:

    xcodegen generate
    xcodebuild -project StartupBot.xcodeproj -scheme StartupBot -configuration Debug \
      -destination "platform=iOS Simulator,id=${QA_SIM_UDID:?set the dedicated QA simulator UUID}" \
      -derivedDataPath ../DerivedData STARTUPBOT_MOBILE_ORIGIN=https://127.0.0.1:39487 build

Install the generated Debug-iphonesimulator StartupBot.app on that QA simulator. Select Vietnamese in the app, open “Chat không cần máy tính”, request a code for iosqa@example.test and enter 12345678. Send a short message and check the canonical reply “Xin chào”. Under Today, create a reminder with a synthetic title, verify it appears, then delete it. Select “chào” from the assistant reply, confirm saving it, open its citation and check the same words in the original answer. Forget the excerpt and verify it leaves the list. The probe tests the API over TLS; only an independently observed simulator run establishes these UI results.

For the automated Vietnamese journey use a fresh fixture and a fresh disposable QA simulator with no existing app account. The API probe leaves chat history, so use a separate fixture run for this test. After generating the temporary project, run from its ios directory:

    xcodebuild test -project StartupBot.xcodeproj -scheme StartupBot -configuration Debug \
      -destination "platform=iOS Simulator,id=${QA_SIM_UDID:?set the dedicated QA simulator UUID}" \
      -derivedDataPath ../DerivedData -parallel-testing-enabled NO \
      -only-testing:StartupBotUITests/MobileFixtureUITests/testVietnameseStandaloneJourney

The temporary project embeds the fixture origin and includes this test. The integration project does not include it.

To test scheduled AI separately, use another fresh simulator account and fixture. Replace the final selector above with:

    -only-testing:StartupBotUITests/MobileFixtureUITests/testVietnameseManagedAiScheduleConsentAndRevocation

The UI checks the external-provider consent notice, model, first run, expiry and USD limits, cancels once, explicitly authorizes, revokes and reopens the schedule. The fixture uses synthetic wallet credit and a fake provider. This journey covers authorization and revocation only. It does not wait for an inference or exercise real billing.

### Local text draft recovery

Use a fresh isolated fixture and simulator with the scoped-message gateway prerequisite.
Substitute `-only-testing:StartupBotUITests/MobileFixtureUITests/testPrivateDraftSurvivesRestartOnlyUntilSend` in the command above.
The test checks opt-in, termination and relaunch, manual send, and a second launch with the reply present and draft absent.
It does not exercise real accounts or guarantee recovery after submission.
