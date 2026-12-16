# فارسی (fa)

Perso-Arabic, Iranian Persian · RTL · Working draft · 2026-12-16

Use polite plural verbs for professionals and new users, noun phrases for compact controls and natural verb-final guidance. Use Persian ی and ک, نیم‌فاصله in می‌شود, Persian ، and ؟, and «». Keep API isolated in LTR runs. Use هوش مصنوعی in prose.

## Public language samples

[Account setup](https://support.google.com/accounts/answer/27441?hl=fa) · [Telegram login codes](https://www.telegram.org/faq/fa) · [Android permissions](https://support.google.com/android/answer/9431959?hl=fa) · [Google Play subscriptions](https://support.google.com/googleplay/answer/7018481?hl=fa)

Google uses حساب and ایمیل. Android refers to اجازه and Play distinguishes لغو from توقف موقت. Avoid translating an account balance as اعتبار when it means money.

## Working glossary

These choices await independent review. Preserve StartupBot, StartupBot Cloud, AI Twin, Second Brain, provider names and placeholders. Use device-neutral actions when the same copy appears on desktop and mobile.

| English | Preferred wording | Context |
| --- | --- | --- |
| Email / Change email | ایمیل / تغییر ایمیل | Returns to address entry. Sending another code is a separate step. |
| Sign in / Sign out | ورود / خروج | Session actions. Signing out retains the account. |
| Email code / Device code | کد ایمیل / کد دستگاه | Distinguish the inbox from the browser pairing step. |
| AI agent / AI provider | عامل هوش مصنوعی / ارائه‌دهندهٔ هوش مصنوعی | The actor and the service receiving the messages. |
| Model / API key | مدل / کلید API | Keep model IDs unchanged. The key is a credential. |
| Chat history / Privacy | سابقهٔ گفت‌وگوها / حریم خصوصی | Identify where history is saved and which messages are sent. |
| Allow / Deny | اجازه دادن / اجازه ندادن | Device access. Name the resource and scope. |
| Approve / Allow once | تأیید / اجازه فقط برای این بار | Separate approval of a request from temporary access. |
| Account balance / AI usage cost | موجودی حساب / هزینهٔ استفاده از هوش مصنوعی | Distinguish available funds from the amount charged. |
| Subscription / Cancel subscription | اشتراک / لغو اشتراک | State the effective date. Avoid promising a refund. |
| Cloud storage / Phone | فضای ذخیره‌سازی ابری / تلفن | Identify the actual storage location. |
| Workspace / Marketing | فضای کاری / بازاریابی | Team context and business activity. |
| Delete permanently / Cancel | حذف دائمی / لغو | Keep the object visible in irreversible actions. |
| Connection error | اتصال برقرار نشد. اتصال اینترنت را بررسی کنید و دوباره تلاش کنید. | Use only for a confirmed connectivity failure. |
| Retry | تلاش دوباره | Avoid retry advice for payments of unknown status. |

## Regional check

Node ICU 78.3, fa-IR, 16 December 2026 at 15:05 UTC gave `۲۵ آذر ۱۴۰۵، ۱۵:۰۵`. A sample of 12345.67 IRR gave `ریال ۱۲٬۳۴۶`. The sample omits the leading left-to-right mark for source readability. Respect the actual billing currency and device settings. Cardinal plural categories are one, other.

## Confidence and open questions

Verify bidi isolation of mixed identifiers, Persian calendar and digit preferences. Never silently convert rial amounts to tomans. Public help pages provide wording examples, with no hands-on testing of those products. AI, business and payment terms are editorial proposals. Native human review and rendered checks remain open.
