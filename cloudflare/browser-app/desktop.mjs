import {catalogEfforts,imageInput} from "./routes.mjs";
import {provider} from "./providers.mjs";
import { json } from "./auth.mjs";
const providers = ["xai","mistral","minimax","cerebras","groq","greenference","modelgo","meta","deepseek","treg","postiz","openrouter","box","anthropic"];
export function desktop(path, owner, user, selection, preferences, models) {
  const choice=provider(selection?.instanceId || "openai");
  const model=selection?.model || choice.model;
  const connected=!!selection;
  switch (path) {
    case "/api/diagnostics/storage": return json({storage:null,server:owner});
    case "/api/org-library": return json({organization:null,packages:[],installs:[]});
    case "/api/local-apps": return json({apps:[]});
    case "/api/app-triggers": return json({triggers:[],attempts:[],service:{available:false,reason:"unavailable"}});
    case "/api/live/call": return json({call:null});
    case "/api/themes/active": {
      const {accent,day,night}=preferences?.webSettings || {};
      return json(accent&&day&&night?{id:"web",theme:{name:"StartupBot",accent,light:{canvas:day},dark:{canvas:night}}}:{id:null,theme:null});
    }
    case "/api/announcements": return json({cards:[],disabled:true});
    case "/api/notifications": return json({notifications:[]});
    case "/api/webhooks": return json({webhooks:[],attempts:[],ingress:{available:false}});
    case "/api/auth/cli-login": return json({requests:[]});
    case "/api/inbox": return json({threadId:null,botId:null,rows:[],anchor:null});
    case "/api/limit-resets": return json({checkedAt:Date.now(),engines:[]});
    case "/api/published-apps": return json({apps:[]});
    case "/api/brand": return json({brand:{name:"StartupBot"},source:"default"});
    case "/api/health": return json({app:"openmausbot",version:"1.0.1",static:true,capabilities:{},box:"off"});
    case "/.well-known/openmausbot/environment": return json({environmentId:owner,label:"StartupBot",platform:"web",version:"1.0.1",capabilities:{remoteSessions:true,selfUpdate:"operator"}});
    case "/api/instances": return json({instances:[webInstance(choice,model,models,connected)],claudeSignIn:false});
    case "/api/config": return json({
      ...Object.fromEntries(providers.map(p=>[p,{configured:false}])),openai:{configured:connected && choice.id==="openai"},
      bugReportsEnabled:false,cloudStarter:false,waitingForRoom:false,pausedBots:[],pausedByPerson:{bots:[],departments:[]},heldBots:[],
      xResearch:{included:false},fleet:{available:false},toolGroups:[],edition:{edition:"oss",features:[]},
      budgets:{},billing:{currency:"USD",prices:{}},decisions:{retentionDays:180},safetyFloor:{enabled:false},
      privacy:{offTheGrid:false,usageDataChoice:true,dailyCheckinChoice:true,usageData:false,dailyCheckin:false},
      openaiCompat:{configured:false,url:""},composio:{configured:false,mode:"unavailable"},vps:{configured:false,servers:[]},
      opencodeGo:{configured:false,providerKeys:[]},tts:{configured:false,ready:false,voice:""},decider:{configured:false,enabled:false,jobs:{}},
      helpers:{own:{},extraction:{ready:false}},imageGen:{configured:false,connections:{},ready:false,primary:{}},
      videoGen:{configured:false,connections:{},ready:false,primary:{}},savedKeys:{},live:{configured:false,voice:"",readTypedReplies:false},
      ...(user.accountHistory && {accountHistory:true}),
      profile:{name:preferences?.webSettings?.name||user.name||"",email:user.email||"",
        aboutMe:preferences?.webSettings?.aboutMe||"",avatarUrl:preferences?.webSettings?.avatarUrl||null},managedPolicy:null,language:"",computerName:"StartupBot Web",everyBotRules:"",
      rooms:{turnTimeoutMinutes:5},mcp:{callTimeoutMinutes:10},automaticRecovery:{enabled:false},threadTitles:{model:null,instances:[choice.id]},
      cacheKeepWarm:{enabled:false},teammateSkills:"apply",newBots:preferences?.newBotEffort ? {effort:preferences.newBotEffort} : {},threads:{maxConcurrentPerBot:1},localVm:{mode:"shared",maxInstances:0},
      features:{showToolCalls:preferences?.showToolCalls===true,promotions:preferences?.promotions===true,skillsLibrary:preferences?.skillsLibrary!==false,skillAuthoring:false,browser:false,sharedComputers:false,threadTabs:preferences?.threadTabs!==false,skillBurger:false,savedSteps:false,suggestedReplies:preferences?.suggestedReplies===true,roomFeed:true},
      onboarding:{completedAt:"2026-12-20T00:00:00Z",version:1,reelSeen:true,hintsSeen:[]},
      browserEngine:{kind:"unavailable",installable:false,myChrome:false},browserProfiles:[],signIn:{admins:[],members:[]},
      membership:{authority:"local",pairingCodes:false},workspaceBanner:null,...preferences
    });
    default: return null;
  }
}

export function webInstance(choice,model,models,connected=true,supported=new Map(),images=new Map(),prices=new Map(),catalogState) {
  const offered=models ?? [model];
  const unconfirmed=catalogState && !catalogState.verified;
  const selected=offered.includes(model) ? model : catalogState ? catalogState.defaultModel??"" : offered[0]||"";
  return {
      instanceId:choice.id,driverKind:"openai-compat",displayName:choice.service,access:"api",
      snapshot:connected ? {state:"available",authenticated:!(unconfirmed && [401,403].includes(catalogState.status)),...(unconfirmed && {unverified:true}),billing:"metered",account:{method:"api-key"}} : {state:"unavailable",reason:"Connect your API key"},
      ...(unconfirmed && {modelsUnconfirmed:true}),
      models:{default:selected,otherModels:model && !offered.includes(model) ? [{id:model,label:model}] : [],options:offered.map(id=>({id,label:id,...(prices.has(id) && {tokenRates:prices.get(id), ...(connected && catalogState?.verified===true && catalogState.ids?.includes(id) && {priceApplicable:true})}),effortLevels:catalogEfforts(choice.id,id,supported),webImageInput:images.get(id)??imageInput(choice.id,id)}))},capabilities:{backgroundText:true,composioMcp:true},
      install:{docsUrl:choice.keys,settings:"connections",platform:"web"},
      cliCandidates:[],...(choice.id==="openai" && {icon:{kind:"preset",preset:"openai"}})
    };
}
