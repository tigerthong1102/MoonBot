declare module "zca-js" {
  export type QrEvent = { type: number; data: { image?: string; display_name?: string } | null; actions: { abort(): unknown } | null };
  export interface API {
    getOwnId(): string;
    getContext(): { imei: string; userAgent: string; language?: string };
    getCookie(): { toJSON(): { cookies?: unknown[] } };
  }
  export class Zalo {
    constructor(options?: { logging?: boolean; selfListen?: boolean; checkUpdate?: boolean; polyfill?: typeof fetch });
    loginQR(options: undefined, callback: (event: QrEvent) => void): Promise<API>;
  }
}
