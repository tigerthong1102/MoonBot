import {exchangeBinding} from "./browser-session.mjs";

export function fixtureBindings() {
  const bindings = new Map();
  return {
    idFromName:name=>name,
    get:name=>({
      exchange:(...args)=>exchangeBinding({
        transaction:fn=>fn({
          get:()=>bindings.get(name),
          put:(_,value)=>bindings.set(name,value),
          setAlarm:()=>undefined
        })
      },...args)
    })
  };
}
