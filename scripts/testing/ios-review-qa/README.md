# Isolated account review UI smoke

On a Mac with Xcode, the iOS 27.2 runtime, XcodeGen and Python 3, run
`python3 scripts/testing/ios-review-qa/run.py`. Allow several GiB free.
The runner prints a private temporary directory, copies tracked iOS sources,
creates a disposable iPhone SE (3rd generation) simulator and deletes that
simulator on exit. Keep the logs and xcresult bundles for review. The temporary
project and DerivedData remain there. The runner samples available space once
a second during xcodebuild and interrupts below 3 GiB. This is a precaution,
not a reservation of disk space.

Only the copy receives a simulator test host and a URLProtocol for the review
client. The host opens the real Settings form with a synthetic session, or
the real email sign-in sheet on relaunch without one. The protocol answers
review requests locally at fixture.invalid. It checks the synthetic account,
receipt, confirmation and eight-digit code, records a synthetic counter,
then drops the confirmation response. Receipt lookup requires exactly one
confirmation and no authorization header. No issuer, mail, provider, live
gateway, trusted CA or real account is needed.

This exercises the app UI and accessibility queries with simulated replies.
It cannot demonstrate server erasure, production routing or VoiceOver speech.
Both a Session test and a UI test cover replacement with the same connection ID.
The UI test replaces the client when the app backgrounds, then checks that a
new hint replaces the previous one. The restart check supplies a saved
synthetic receipt again. Closing the form can still allow a new
request. Never install the temporary copy on a personal simulator or device.

## Scope of the SE evidence

On iOS 27.2 the previous form failed to open in English and Vietnamese.
UIKit reported competing presentations at both taps. Moving presentation
to the request button and capability loading to a single stable row restored
the form. The two modifier changes were tested together.

Across focused runs on the SE, the disabled build hid both links, a gateway
404 hid submission but kept lookup, and dismissal and same-ID replacement
cleared the old form. The final English and Vietnamese runs checked the
masked hint, the seven-digit disabled and eight-digit enabled confirmation
button, the warning inside the confirmation dialog, unknown outcome after
a dropped response, and pending status after terminating and relaunching
the app signed out. The other checks ran before the final button identifier
and selector adjustment. These were separate runs. No real OTP was sent.
