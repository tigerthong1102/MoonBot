// Only the owner-visible brief carries a service area into model calls.
export function marketGuidance(brief,structured=false) {
  const rule=" For market decisions use the actual service area, customers and channels. Never infer reach from headquarters, language or legal address. Ask if unclear. ";
  if (!/[?？][^|\n]+\| [^|\n]+ \|/u.test(brief)) return rule;
  return rule+"Respect the stated country, region, locality and delivery or online limits. Compare only alternatives serving the same buyers there. Require evidence of coverage even for nearby or online sellers. An outside supplier qualifies only with documented service into this area. Reject conflicting or negative evidence. Check every narrower constraint in the brief including radius, channel, delivery time and current terms. If any is uncertain, ask separately without a candidate line. Do not expand the market. Never claim a search. "+
    (structured ? "In candidates list up to three qualifying business names copied exactly from the brief, with evidence of service and the exact area on the same line. Exclude uncertain and rejected sellers. Return [] if none. In answer explain the selection and any open questions." :
      "For each supported candidate use a separate line with ? Name | exact area from template | full evidence line including the exact area and all terms, copied verbatim. You may omit the leading seller name. Omit unsupported names. If missing, ask for local evidence or suggest a type of substitute to check. ");
}
