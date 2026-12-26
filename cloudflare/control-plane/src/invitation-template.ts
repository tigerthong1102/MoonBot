import logo from "./inbox-logo.json";
import ios from "./inbox-ios-qr.json";
import languages from "../../../shared/localization/registry.json";
import invitations from "./inbox-invitation-copy.json";

const escapeHTML = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

type Mail = {
  email: string;
  language: keyof typeof invitations;
  subject: string;
  heading: string;
  hint: string;
  action: string;
  open: string;
  stop: string;
  unsubscribe: string;
  signupQR?: Uint8Array;
};

export function renderInvitation({ email, language, subject, heading, hint, action, open, stop, unsubscribe, signupQR }: Mail) {
  const metadata = languages.find(item => item.id === language)!;
  const { about, pitch } = invitations[language];
  const desktop = "https://startupbot.ai/" + (language === "zh" ? "zh-cn" : language) + "/download/";
  const web = "https://app.startupbot.ai/";
  const platforms = signupQR ? "macOS · Windows · Linux · iOS · Android · Web\n" + open
    : "macOS · Windows · Linux\n" + desktop + "\n\niOS · App Store\n" + ios.url + "\n\n" + web;
  const image = signupQR ? "startupbot-invite" : "startupbot-ios";
  const text = [heading, hint, action + "\n" + open, "Build Your AI Team", about, ...pitch,
    platforms, stop + "\n" + unsubscribe].join("\n\n");
  const html = `<!doctype html>
<html lang="${metadata.tag}" dir="${metadata.dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f5f6f8;color:#17191d;font-family:Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:500px;background:#fff;border:1px solid #e4e7eb;border-radius:20px">
<tr><td style="padding:32px 28px;text-align:${metadata.dir === "rtl" ? "right" : "left"}">
<table role="presentation" cellpadding="0" cellspacing="0" dir="ltr"><tr>
<td width="46" valign="middle"><img src="cid:startupbot-logo" alt="" width="40" height="40" style="display:block;border:0"></td>
<td valign="middle" style="font-size:19px;line-height:24px;font-weight:700;letter-spacing:-0.4px">StartupBot</td>
</tr></table>
<h1 style="font-size:24px;line-height:1.35;margin:24px 0 12px;overflow-wrap:anywhere">${escapeHTML(heading)}</h1>
<p style="margin:0 0 24px;font-size:16px;line-height:1.55;color:#444b57">${escapeHTML(hint)}</p>
<a href="${escapeHTML(open)}" style="display:inline-block;background:#17191d;border-radius:24px;color:#fff;padding:14px 22px;font-size:16px;font-weight:700;text-decoration:none"><strong>${escapeHTML(action)}</strong></a>
<div style="border-top:1px solid #e4e7eb;margin-top:32px;padding-top:20px">
<h2 style="font-size:19px;line-height:1.35;margin:0 0 10px">Build Your AI Team</h2>
${[about,...pitch].map(paragraph => `<p style="font-size:15px;line-height:1.55;color:#444b57;margin:0 0 12px">${escapeHTML(paragraph)}</p>`).join("")}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td style="font-size:14px;line-height:2.2;overflow-wrap:anywhere">
${signupQR ? `<a style="color:#1856a6" href="${escapeHTML(open)}">macOS · Windows · Linux · iOS · Android · Web</a>` : `<a style="color:#1856a6" href="${desktop}">macOS · Windows · Linux</a><br>
<a style="color:#1856a6" href="${ios.url}">iOS · App Store</a><br>
<a style="color:#1856a6" dir="ltr" href="${web}">app.startupbot.ai</a>`}</td>
<td align="center" width="92"><a href="${escapeHTML(signupQR ? open : ios.url)}"><img src="cid:${image}" alt="${signupQR ? escapeHTML(action) : "iOS · App Store"}" width="90" height="90" style="display:block;border:0"></a>${signupQR ? "" : '<span style="font-size:12px;color:#565e6b">iOS</span>'}</td>
</tr></table></div>
<div style="border-top:1px solid #e4e7eb;margin-top:32px;padding-top:20px">
<a href="${escapeHTML(unsubscribe)}" style="font-size:13px;line-height:1.6;color:#565e6b">${escapeHTML(stop)}</a>
</div></td></tr></table></td></tr></table></body></html>`;
  return {
    to: email, subject, text, html,
    attachments: [{ disposition: "inline" as const, contentId: image, type: "image/png",
      filename: image + ".png", content: signupQR ?? Uint8Array.from(atob(ios.png), c => c.charCodeAt(0)) },
      { disposition: "inline" as const, contentId: "startupbot-logo", type: "image/png",
        filename: "startupbot.png", content: Uint8Array.from(atob(logo.png), c => c.charCodeAt(0)) }],
  };
}
