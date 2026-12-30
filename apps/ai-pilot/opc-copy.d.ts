export function companyText(locale: string): (key: string) => string | undefined;
export function companySuffixes(companies: readonly { name: string; id: string }[]): Map<string, string>;
