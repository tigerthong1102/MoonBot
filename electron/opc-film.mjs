import {specialistText} from "./opc-choices.mjs";
import {Fault} from "../apps/ai-pilot/ledger.mjs";

const options={
  palette:["indigo","jade","plum"],
  hero:["firefly","paperPlane"],
  ending:["lighthouse","constellation"],
  business:["commission","licensing","sponsorship"],
};
const keyList=[...Object.keys(options),"title","opening","turn","endingLine"];
const checks=["rights","audience","brief"];
const risks=["rights","fit","cost"];
const reviewText=locale=>{
  const t=specialistText(locale);
  return key=>t("kenGoal.filmReview."+key);
};

export async function produceShort(ask,brief,reference,baseline,variable) {
  const warnings=[];
  const text=reviewText(brief.locale);
  let response,check;
  if (baseline) {
    const edit=variable==="opening" || variable==="title";
    const [title,opening,turn,endingLine]=baseline.captions;
    response={...baseline,title,opening,turn,endingLine};
    const key=edit?variable:"review";
    const revision=brief.hold?{review:variable==="pitch"?"brief":"audience"}:await ask("film",edit?
      "Rewrite only the selected caption for the approved test. Keep the same story, use at most six words and make it different from the baseline.":
      "Keep the film unchanged. Choose the most useful check for this experiment: rights, audience or brief.",
      {...brief,baseline,variable},[key],reference?.task,edit?undefined:{review:{enum:checks}});
    if (edit) {
      if (response[key]===revision[key].trim().normalize("NFC")) warnings.push("unverified_reference");
      response[key]=revision[key];
    } else if (checks.includes(revision.review)) check=revision.review;
    else warnings.push("unverified_reference");
  } else response=await ask("film",
    "Direct a silent original animated fable. A tiny firefly or paper plane carries light across a dark ocean, nearly loses it in a storm, then lights a lighthouse or a constellation. Choose the hero, ending, color palette and one business hypothesis. Invent a distinctive emotional reason for this journey. Write a poetic title (at most four words) and three short connected story captions in opening, turn and endingLine (at most eight words each). Avoid headings, scene descriptions, brands, famous characters and real people. For licensing choose a story that a distributor might license. For sponsorship consider brand fit. For commissions consider client briefs. In Vietnamese use đom đóm for firefly, máy bay giấy for paper plane. No claims of actual income, distribution or rights.",
    {...brief,reference:reference?.evidence},keyList,reference?.task,
    Object.fromEntries(Object.entries(options).map(([key,values])=>[key,{enum:values}])));
  for (const [key,values] of Object.entries(options)) {
    if (!values.includes(response[key])) throw new Fault(409,"opc_local_failed");
  }
  const {title,opening,turn,endingLine,palette,hero,ending,business}=response;
  const captions=[title,opening,turn,endingLine].map(x=>x.trim().normalize("NFC"));
  if (new Set(captions).size!==4 || captions.some((x,i)=>x.length>(i?78:40) || /đom bọ|\n|https?:|@/i.test(x)) ||
      /[$€₫%]|https?:|guaranteed|đảm bảo|đã (?:thu|kiếm)/iu.test(captions.join(" "))) warnings.push("unverified_reference");
  return {warnings,film:{palette,hero,ending,captions,business},deliverable:captions.join("\n"),
    basis:text("businesses."+business),
    next:check?text("checks."+check):text("tests."+business),evidence:reference?.evidence};
}

export function buyerReview(film,locale) {
  const text=reviewText(locale);
  const {business}=film.film;
  if (!options.business.includes(business)) throw new Fault(409,"opc_local_failed");
  return {
    schema:{risks:{enum:risks}},
    resolve({risks:key}) {
      if (!risks.includes(key)) throw new Fault(409,"opc_local_failed");
      return {decision:text("tests."+business),risks:text("risks."+key),
        next:[text("follow."+business),text("wait"),text("cash")].join(" ")};
    },
  };
}
