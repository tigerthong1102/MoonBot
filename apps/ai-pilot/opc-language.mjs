import names from "../../shared/app-language-names.json" with {type:"json"};

const languages = new Intl.DisplayNames("en", {type:"language"});
export const isCompanyLanguage = code => typeof code==="string" && Object.hasOwn(names,code);

export function companyLanguageName(code) {
  if (!isCompanyLanguage(code)) return "English";
  return languages.of(code==="zh"?"zh-Hans":code==="zh-tw"?"zh-Hant":code);
}

export function companyLanguageRule(code) {
  if (!isCompanyLanguage(code)) return "";
  return " Write all prose in "+companyLanguageName(code)+" ("+names[code]+") even if the input uses another language, unless a different output language is explicitly requested. Keep JSON keys and enum values unchanged.";
}
