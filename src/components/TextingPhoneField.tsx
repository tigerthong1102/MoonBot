import { useId, useMemo, type RefObject } from "react";
import { activeLocale, t } from "@/lib/i18n";
import { normalizeIMessageAddress } from "../../shared/imessage";
import { Select } from "./Select";
import { SETTINGS_INPUT } from "./SettingsPrimitives";

// ITU E.164 country calling codes. Regions on a shared numbering plan use its common prefix.
const callingCodes: Record<string, string> = {
  AC: "247", AD: "376", AE: "971", AF: "93", AG: "1", AI: "1", AL: "355", AM: "374", AO: "244", AR: "54",
  AS: "1", AT: "43", AU: "61", AW: "297", AX: "358", AZ: "994", BA: "387", BB: "1", BD: "880", BE: "32",
  BF: "226", BG: "359", BH: "973", BI: "257", BJ: "229", BL: "590", BM: "1", BN: "673", BO: "591", BQ: "599",
  BR: "55", BS: "1", BT: "975", BW: "267", BY: "375", BZ: "501", CA: "1", CC: "61", CD: "243", CF: "236",
  CG: "242", CH: "41", CI: "225", CK: "682", CL: "56", CM: "237", CN: "86", CO: "57", CR: "506", CU: "53",
  CV: "238", CW: "599", CX: "61", CY: "357", CZ: "420", DE: "49", DJ: "253", DK: "45", DM: "1", DO: "1",
  DZ: "213", EC: "593", EE: "372", EG: "20", EH: "212", ER: "291", ES: "34", ET: "251", FI: "358", FJ: "679",
  FK: "500", FM: "691", FO: "298", FR: "33", GA: "241", GB: "44", GD: "1", GE: "995", GF: "594", GG: "44",
  GH: "233", GI: "350", GL: "299", GM: "220", GN: "224", GP: "590", GQ: "240", GR: "30", GT: "502", GU: "1",
  GW: "245", GY: "592", HK: "852", HN: "504", HR: "385", HT: "509", HU: "36", ID: "62", IE: "353", IL: "972",
  IM: "44", IN: "91", IO: "246", IQ: "964", IR: "98", IS: "354", IT: "39", JE: "44", JM: "1", JO: "962",
  JP: "81", KE: "254", KG: "996", KH: "855", KI: "686", KM: "269", KN: "1", KP: "850", KR: "82", KW: "965",
  KY: "1", KZ: "7", LA: "856", LB: "961", LC: "1", LI: "423", LK: "94", LR: "231", LS: "266", LT: "370",
  LU: "352", LV: "371", LY: "218", MA: "212", MC: "377", MD: "373", ME: "382", MF: "590", MG: "261", MH: "692",
  MK: "389", ML: "223", MM: "95", MN: "976", MO: "853", MP: "1", MQ: "596", MR: "222", MS: "1", MT: "356",
  MU: "230", MV: "960", MW: "265", MX: "52", MY: "60", MZ: "258", NA: "264", NC: "687", NE: "227", NF: "672",
  NG: "234", NI: "505", NL: "31", NO: "47", NP: "977", NR: "674", NU: "683", NZ: "64", OM: "968", PA: "507",
  PE: "51", PF: "689", PG: "675", PH: "63", PK: "92", PL: "48", PM: "508", PR: "1", PS: "970", PT: "351",
  PW: "680", PY: "595", QA: "974", RE: "262", RO: "40", RS: "381", RU: "7", RW: "250", SA: "966", SB: "677",
  SC: "248", SD: "249", SE: "46", SG: "65", SH: "290", SI: "386", SJ: "47", SK: "421", SL: "232", SM: "378",
  SN: "221", SO: "252", SR: "597", SS: "211", ST: "239", SV: "503", SX: "1", SY: "963", SZ: "268", TA: "290",
  TC: "1", TD: "235", TG: "228", TH: "66", TJ: "992", TK: "690", TL: "670", TM: "993", TN: "216", TO: "676",
  TR: "90", TT: "1", TV: "688", TW: "886", TZ: "255", UA: "380", UG: "256", US: "1", UY: "598", UZ: "998",
  VA: "39", VC: "1", VE: "58", VG: "1", VI: "1", VN: "84", VU: "678", WF: "681", WS: "685", XK: "383",
  YE: "967", YT: "262", ZA: "27", ZM: "260", ZW: "263",
};

export type TextingPhoneDraft = { region: string; value: string };
export function defaultTextingPhoneDraft(locale = activeLocale()): TextingPhoneDraft {
  const region = new Intl.Locale(locale).maximize().region ?? "US";
  return { region: Object.hasOwn(callingCodes, region) ? region : "US", value: "" };
}

type Choice = { region: string; label: string };
const cache = new Map<string, Choice[]>();
function regionChoices(locale: string) {
  let choices = cache.get(locale);
  if (!choices) {
    const names = new Intl.DisplayNames(locale, { type: "region" }), collator = new Intl.Collator(locale);
    choices = Object.entries(callingCodes).map(([region, code]) => ({ region, code, name: names.of(region) ?? region }))
      .sort((a, b) => collator.compare(a.name, b.name))
      .map(({ region, code, name }) => ({ region, label: "+" + code + " · " + name }));
    cache.set(locale, choices);
  }
  return choices;
}

// Only remove a domestic trunk prefix for plans where the rule is unambiguous.
// Other ambiguous national forms require the explicit international number.
const trunkZero = new Set(["20", "27", "31", "32", "33", "40", "41", "43", "44", "46", "49", "61", "62", "64", "66", "81", "82", "84", "90", "91", "353", "358"]);
export function textingPhoneNumber({ region, value }: TextingPhoneDraft, normalize = normalizeIMessageAddress) {
  const text = value.trim();
  if (!text) return null;
  if (text.startsWith("+")) {
    if (!/^\+[0-9 ()-]+$/.test(text)) return null;
    const number = text.replace(/[ ()-]/g, "");
    if (/^\+(44|84)0/.test(number)) return null;
    return normalize(number);
  }
  if (!/^[0-9(][0-9 ()-]*$/.test(text) || !Object.hasOwn(callingCodes, region)) return null;
  const prefix = callingCodes[region]!;
  let digits = text.replace(/[ ()-]/g, "");
  if (digits.startsWith("00")) return null;
  if (digits.startsWith("0") && prefix !== "39") {
    if (!trunkZero.has(prefix)) return null;
    digits = digits.slice(1);
  }
  if (prefix === "1" && digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  return normalize("+" + prefix + digits);
}

export function TextingPhoneField({ label, countryLabel, draft, onChange, disabled = false, inputRef, onEnter }: {
  label: string; countryLabel: string; draft: TextingPhoneDraft;
  onChange(next: TextingPhoneDraft): void; disabled?: boolean; inputRef?: RefObject<HTMLInputElement | null>; onEnter?(): void;
}) {
  const id = useId(), locale = activeLocale();
  const options = useMemo(() => regionChoices(locale).map(choice =>
    <option key={choice.region} value={choice.region}>{choice.label}</option>), [locale]);
  const terms = useMemo(() => {
    const english = new Intl.DisplayNames("en", { type: "region" });
    return new Map(regionChoices(locale).map(({ region }) => [region, [english.of(region) ?? region]]));
  }, [locale]);
  const international = draft.value.trim().startsWith("+");
  return <div className="flex flex-col gap-1.5">
    <label htmlFor={id} className="font-medium">{label}</label>
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Select aria-label={countryLabel} dir="ltr" className="max-w-[45%]" disabled={disabled}
        search={{ label: countryLabel, empty: t("chat.find.noResults"), terms }}
        value={international ? "" : draft.region} onChange={e => onChange({ region: e.target.value, value: international ? "" : draft.value })}>
        {international && <option value="" disabled>{t("sms.international")}</option>}
        {options}
      </Select>
      <input id={id} type="tel" inputMode="tel" dir="ltr" spellCheck={false} autoComplete="off" maxLength={40}
        className={SETTINGS_INPUT + " min-w-0 flex-1 basis-32 tabular-nums"} ref={inputRef} disabled={disabled} value={draft.value}
        onChange={e => onChange({ ...draft, value: e.target.value })}
        onKeyDown={e => { if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); } }} />
    </div>
  </div>;
}
