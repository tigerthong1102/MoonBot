import {DatabaseSync} from "node:sqlite";
import {createPagePublicationRequests,type PageForReview} from "../pages/publication-requests.ts";
import {createPagePublicationRequestRoutes} from "../routes/page-publication-requests.ts";
import {createPublicationReviewProof} from "./publication-review-proof.ts";
import {desktopParent,type ParentPortLike} from "../parent-port.ts";
import {pairedTwinIdentities} from "../phone-twin-grants.ts";
import type {Store} from "../store.ts";
import type { createPublishedPages } from "../pages/service.ts";
import type {ChatApps} from "../chat-apps.ts";
import {PASS,type RouteHandler} from "../routes/pass.ts";
type ReviewStore=Pick<Store,"groupByThread"|"botByThread"|"activePath">;
export function staticReviewMetadata(store:ReviewStore,thread:string,message:string){
  const bot=store.botByThread(thread);if(!bot||bot.threadId!==thread||store.groupByThread(thread))return;
  const row=store.activePath(thread).find(m=>m.id===message);
  if(row?.role!=="bot"||(row.from?.botId&&row.from.botId!==bot.id)||row.kind!=="app"||row.app?.source!=="html"||row.app.format||row.app.blocked||row.app.live||row.app.liveHeld||row.app.report||row.publishedPage||!Number.isSafeInteger(row.app.bytes)||row.app.bytes<1||row.app.bytes>1_048_576||!/^[a-f0-9]{64}$/.test(row.app.doc)||!Number.isSafeInteger(row.app.rev)||row.app.rev<0)return;
  return {bot:bot.id,doc:row.app.doc,rev:row.app.rev,title:row.app.title};
}
export function staticAppForReview(store:ReviewStore,chat:Pick<ChatApps,"publishablePage">,thread:string,message:string):PageForReview|undefined{
  const meta=staticReviewMetadata(store,thread,message);if(!meta)return;const p=chat.publishablePage(thread,message,meta.rev);
  if(!p.ok||p.rev!==meta.rev||p.folder||p.files.length!==1)return;return {source:"html",...meta,title:p.title,files:p.files};
}
export function createLocalPageReviewHost(options:{safe():boolean;page(thread:string,message:string):PageForReview|undefined;peek?(thread:string,message:string):Pick<PageForReview,"doc"|"rev"|"title"|"bot">|undefined;port?:ParentPortLike;fleet?:()=>ReadonlyMap<string,string>;execute?:Parameters<typeof createPagePublicationRequests>[0]["execute"]}):RouteHandler{
  const port=options.port??desktopParent;let active:RouteHandler|undefined;const publishing=!!options.execute,root=publishing?"/api/local/private-page-publication":"/api/local/page-publication-review",suffix=publishing?"private-page-publication-requests":"page-publication-requests";
  return async ctx=>{
    if(!ctx.path.startsWith(root)&&!ctx.path.startsWith("/api/companion/"+suffix+"/")&&!(ctx.path.startsWith("/api/companion/threads/")&&ctx.path.endsWith("/"+suffix)))return PASS;
    if(!port||!options.safe())return ctx.json(ctx.res,404,{error:"not_found"});
    if(!active){const fleet=options.fleet??pairedTwinIdentities,proof=createPublicationReviewProof(port,options.safe,fleet);
      const queue=createPagePublicationRequests({db:new DatabaseSync(":memory:",{allowExtension:false}),scope:proof.scope,pair:proof.pair,enrollment:device=>fleet().get(device),page:options.page,peek:options.peek,confirm:proof.confirm,...(options.execute?{execute:options.execute,fresh:proof.fresh}:{})});active=createPagePublicationRequestRoutes(queue,proof.refresh,publishing);}
    return active(ctx);
  };
}

export function createLocalPageReviewRoutes({ store, chatApps, publisher, safe }: {
  store: ReviewStore & Pick<Store, "patchMessage">;
  chatApps: Pick<ChatApps, "publishablePage">;
  publisher: Pick<ReturnType<typeof createPublishedPages>["publisher"], "publishPrivateNew">;
  safe(): boolean;
}): RouteHandler[] {
  const access = {
    safe,
    page: (thread: string, message: string) => staticAppForReview(store, chatApps, thread, message),
    peek: (thread: string, message: string) => staticReviewMetadata(store, thread, message),
  };
  // Each action requires its own proof, queue, and owner decision.
  return [
    createLocalPageReviewHost(access),
    createLocalPageReviewHost({
      ...access,
      execute: (candidate, authorize) => publisher.publishPrivateNew({
        id: candidate.id, botId: candidate.bot, threadId: candidate.thread, messageId: candidate.message,
        prepare: authorize,
        post: receipt => {
          const { thread, message } = candidate;
          const row = staticReviewMetadata(store, thread, message);
          return Boolean(row?.doc === candidate.doc && row.rev === candidate.rev && row.bot === candidate.bot
            && store.patchMessage(thread, message, { publishedPage: receipt }));
        },
      }),
    }),
  ];
}
