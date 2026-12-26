export function createPublicationReviewOwner(options:{
  current(proc:unknown):{key:string;window:object}|null;
  streams():Promise<{device:string;epoch:string}[]|null>;
  show(window:object,options:{signal:AbortSignal;message:string;detail:string;buttons:string[]}):Promise<{response:number}>;
  t(key:string,values?:Record<string,unknown>):string;
  now?:()=>number;
  onInvalidate?:()=>void;
}):{receive(proc:object,message:unknown):boolean;invalidate():void};
