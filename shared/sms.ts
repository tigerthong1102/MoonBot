// Keep the country code explicit, including any significant zeroes.
export function smsNumber(raw: string): string | null {
  if (raw.length > 48 || !/^\+[1-9][0-9 ()-]+$/.test(raw.trim())) return null;
  const phone = raw.trim().replace(/[ ()-]/g, "");
  return /^\+[1-9][0-9]{7,14}$/.test(phone) ? phone : null;
}

export type SmsState = {
  destination: string;
  until: number;
  joinUntil: number;
  peers: { number: string; phrase?: string }[];
  messages: { from: string; at: number; text: string }[];
};
