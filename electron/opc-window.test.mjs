import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";
import { localCompanyWindow, isCompanyWindow } from "./opc-window.mjs";

const state = vi.hoisted(() => ({windows:[], close:vi.fn(), run:vi.fn()}));
vi.mock("../scripts/build-opc-renderer.mjs",()=>({buildCompanyRenderer:vi.fn()}));
vi.mock("./opc-store.mjs",()=>({openLocalCompany:()=>state}));
vi.mock("electron",()=>({
  app:{getPath:()=>"/tmp",getAppPath:()=>"/preview",isPackaged:false},
  ipcMain:{handle(_name,handler){state.request=handler;}},
  BrowserWindow:class extends EventEmitter {
    constructor(options) {
      super();
      this.options=options;
      this.webContents=Object.assign(new EventEmitter(),{mainFrame:{},setWindowOpenHandler(){},session:{
        setPermissionRequestHandler(){},setPermissionCheckHandler(){},webRequest:{onBeforeRequest(){}},
      }});
      state.windows.push(this);
    }
    show=vi.fn();
    focus=vi.fn();
    destroy(){this.emit("closed");}
    isDestroyed(){return false;}
    async loadURL(url){this.webContents.mainFrame.url=url;await state.loading;}
  },
}));
beforeEach(()=>{state.windows.length=0;state.loading=undefined;vi.clearAllMocks();});

it("opens once, ignores other windows and recovers after renderer failure",async()=>{
  const unavailable=vi.fn();
  const open=localCompanyWindow({language:()=>"vi",unavailable});
  expect(state.windows).toHaveLength(0);
  await Promise.all([open(),open()]);
  expect(state.windows).toHaveLength(1);
  const win=state.windows[0];
  expect(isCompanyWindow(win)).toBe(true);
  expect(win.options.webPreferences).toMatchObject({nodeIntegration:false,sandbox:true,contextIsolation:true});
  const sender=win.webContents, senderFrame=sender.mainFrame;
  const action={action:"list"};
  state.request({sender,senderFrame:{...senderFrame}},action);
  state.request({sender:{},senderFrame},action);
  expect(state.run).not.toHaveBeenCalled();
  state.request({sender,senderFrame},action);
  expect(state.run).toHaveBeenCalledOnce();
  win.webContents.emit("render-process-gone");
  expect(unavailable).toHaveBeenCalledOnce();
  expect(state.close).toHaveBeenCalledOnce();
  await open();
  expect(state.windows).toHaveLength(2);
  state.request({sender,senderFrame},action);
  expect(state.run).toHaveBeenCalledOnce();
  state.windows[1].destroy();
});

it("never brings back a window closed during startup",async()=>{
  const unavailable=vi.fn();
  const open=localCompanyWindow({language:()=>"en",unavailable});
  const load=Promise.withResolvers();
  state.loading=load.promise;
  const work=open();
  const win=state.windows[0];
  await vi.waitFor(()=>expect(win.webContents.mainFrame.url).toContain("lang=en"));
  win.destroy();
  load.resolve();
  await work;
  expect(win.show).not.toHaveBeenCalled();
  expect(unavailable).not.toHaveBeenCalled();
  expect(state.close).toHaveBeenCalledOnce();
});

it("keeps the app locale and skin for the preview language choice",async()=>{
  const open=localCompanyWindow({language:()=>"pt-br",skin:()=>"atelier",unavailable:vi.fn(),t:key=>key});
  await open();
  const win=state.windows[0];
  const params=new URL(win.webContents.mainFrame.url).searchParams;
  expect(params.get("lang")).toBe("pt-br");
  expect(params.get("skin")).toBe("atelier");
  win.destroy();
});

it("closes the unlocked window across account changes",async()=>{
  const display=localCompanyWindow({language:()=>"en",unavailable:vi.fn()});
  display.account("one");
  await display();
  display.account("one");
  expect(state.close).not.toHaveBeenCalled();
  display.account("two");
  expect(state.close).toHaveBeenCalledOnce();
  await display();
  display.account(null);
  expect(state.close).toHaveBeenCalledTimes(2);
});
it("locks at pending offline logout even before credentials are removed",async()=>{
  const display=localCompanyWindow({language:()=>"vi",unavailable:vi.fn()});
  await display();
  display.credentials({},{companionAccountCleanupPending:true});
  expect(state.close).toHaveBeenCalledOnce();
});

it("provides just Ken labels to the active offline window without opening the company store",async()=>{
  const open=localCompanyWindow({language:()=>"vi",unavailable:vi.fn()});
  await open();
  const sender=state.windows[0].webContents,senderFrame=sender.mainFrame;
  const labels={action:"kenLabels"};
  expect(state.request({sender,senderFrame:{}},labels)).toEqual({error:"error"});
  const {en,vi:vietnamese}=await state.request({sender,senderFrame},labels);
  expect(en["kenGoal.importCash"]).toBe("Import a local CSV or TSV");
  expect(vietnamese["kenGoal.importCash"]).toBe("Nhập bảng CSV hoặc TSV trên máy");
  expect([...Object.keys(en),...Object.keys(vietnamese)].every(key=>key.startsWith("kenGoal."))).toBe(true);
  expect(state.run).not.toHaveBeenCalled();
  state.windows[0].destroy();
});

it("loads registered profile language packs without reading paths from the renderer",async()=>{
  const open=localCompanyWindow({language:()=>"pt-br",unavailable:vi.fn()});
  await open();
  const sender=state.windows[0].webContents,senderFrame=sender.mainFrame;
  const request=locale=>state.request({sender,senderFrame},{action:"kenLabels",locale});
  const pack=await request("pt-BR");
  expect(pack["pt-br"]["kenGoal.profileLanguage"]).toBe("Idioma da empresa");
  expect((await request("ja")).ja["kenGoal.profileLanguage"]).toBe("会社の言語");
  expect(Object.keys(await request("../de"))).toEqual(["en","vi"]);
  state.windows[0].destroy();
});

it("opens fixed local tool surfaces without forwarding the private task",async()=>{
  const send=vi.fn(),focus=vi.fn(),show=vi.fn();
  const toolsWindow=vi.fn(()=>({webContents:{send,isLoadingMainFrame:()=>false},isMinimized:()=>false,show,focus}));
  const open=localCompanyWindow({language:()=>"en",toolsWindow,unavailable:vi.fn()});
  await open();
  const sender=state.windows[0].webContents,senderFrame=sender.mainFrame;
  const request={action:"investmentTools",section:"mcp",goal:"never forward this"};
  state.request({sender,senderFrame:{...senderFrame}},request);
  state.request({sender,senderFrame},{...request,section:"other"});
  expect(toolsWindow).not.toHaveBeenCalled();
  for(const section of ["mcp","plugins","skills"]) {
    expect(state.request({sender,senderFrame},{...request,section})).toEqual({opened:true});
  }
  expect(send.mock.calls).toEqual(["ken-mcp","ken-plugins","skills"].map(id=>["app:open-settings",id]));
  toolsWindow.mockReturnValueOnce(null);
  expect(state.request({sender,senderFrame},request)).toEqual({opened:false});
  expect(send).toHaveBeenCalledTimes(3);
  expect(state.run).not.toHaveBeenCalled();
});
