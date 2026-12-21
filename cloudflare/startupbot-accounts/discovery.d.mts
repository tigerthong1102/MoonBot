export function accountDiscovery(
  env: { DB: D1Database; NEWS_PUBLIC?: Fetcher; BLOG_PUBLIC?: Fetcher },
  owner: string,
  body: unknown,
  country: unknown,
): Promise<Response>;
export function expireDiscovery(db: D1Database): Promise<void>;
export function refreshBrief(db: D1Database): Promise<void>;
export function readPin(db: D1Database, lang: string): Promise<string | null>;
