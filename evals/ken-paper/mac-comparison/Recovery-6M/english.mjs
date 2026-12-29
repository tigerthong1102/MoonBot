import {agent as baseAgent} from '../Adaptive-6M/policy.mjs'
import {isolated} from '../Paper-6M-runtime-806269f174/evals/ken-paper/company.mjs'
export function englishPrompt(prompt){
 const first=prompt.indexOf('\n')
 if(first<0)throw Error('Missing prompt boundary')
 return prompt.slice(0,first).replace('Use Vietnamese for prose.','Use English for all prose, including recommendations, reasons and review triggers.')+prompt.slice(first)
}
export function agent(c,generate=isolated){
 return baseAgent(c,(model,prompt,callback)=>generate(model,englishPrompt(prompt),callback))
}
export function displayText(value){
 if(!value)return ''
 return /[ĐđĂăƠơƯưẠ-ỹ]/u.test(value.normalize('NFC'))?'The original text is available in the linked source record.':value
}
