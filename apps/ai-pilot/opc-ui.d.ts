export function installCompany(options: {
  el: (id: string) => HTMLElement;
  api: (path: string, body: Record<string, unknown>) => Promise<Response>;
  owner: () => string | undefined;
  locale: string;
  profileLocale: string;
  languageNames: Record<string, string>;
  companySelect?: typeof import("../../electron/opc-select.js").companySelect;
  translate?: (key: string, params?: Record<string, string | number>) => string | undefined;
  pdfText?: (bytes: ArrayBuffer) => Promise<{ text: string }>;
  profilesOnly: true;
}): (mode?: "pilot" | "profiles" | "export") => void;
