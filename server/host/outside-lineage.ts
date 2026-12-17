// Modified for StartupBot.
// External input keeps its provenance in the conversation and in the requests, jobs and hand-offs it starts.
import { CLOUD_OUTSIDE_KEY } from "../cloud-sharing.ts";
import type { HandoffView } from "../coordinator.ts";
import { eventOrigin, type WorkOrigin } from "../peer-provenance.ts";
import type { RoutineRun } from "../routines.ts";
import { serverLine } from "../server-lines.ts";
import type { Store } from "../store.ts";

/** What a turn hears when it tries to carry outside work into a conversation that is not outside. */
export const OUTSIDE_STAYS_HERE = "This work came in from outside, so it stays in this conversation and can't reach that one. Finish it here and say plainly what a person would need to do.";

const ROUTINE_FROM_BEFORE = "server.outside.routineFromBefore";
const ROUTINE_FROM_OUTSIDE = "server.outside.routineFromOutside";
const CONVERSATION_FROM_BEFORE = "server.outside.conversationFromBefore";
const CONVERSATION_FROM_OUTSIDE = "server.outside.conversationFromOutside";
const TURN_FROM_OUTSIDE = "server.outside.turnFromOutside";

const MAX_HOPS = 32;

/** An outside event started this run: every webhook-kind run but the follow-up of a wait a person's own turn set, which is
 * that person's work still. A wait with no such record (an older one, or one a turn that proved nothing set) stays outside. */
export const outsideEvent = (run: Pick<RoutineRun, "triggerSource" | "eventSource" | "waitSetBy">): boolean =>
  run.triggerSource === "webhook" && !(run.eventSource === "wait" && (run.waitSetBy === "owner" || run.waitSetBy === "person"));

export interface OutsideLineageDeps {
  /** A Cloud home of any kind. */
  home: boolean;
  team: boolean;
  /** A Cloud only its owner has ever used. */
  solo(): boolean;
  store: Pick<Store, "botByThread" | "taskByThread" | "patchTask" | "messagesFor" | "groupByThread" | "appendMessage">;
  /** This conversation's running turn was started confined. */
  confinedNow(threadId: string): boolean;
  activeRun(threadId: string): RoutineRun | null;
  /** The newest run in this conversation, ended or not. */
  lastRun(threadId: string): RoutineRun | null;
  /** The origin of the request this conversation works on, as the harness recorded it when its turn started. */
  requestOrigin(threadId: string): WorkOrigin | undefined;
  writer(routineId: string): string | undefined;
  starters(threadId: string): (string | undefined)[];
  active(): HandoffView[];
  /** Someone but the owner opened it, on a personal Cloud. */
  guestOpened(threadId: string): boolean;
  ownerPerson(person: string | undefined): boolean;
  // Read lazily: index.ts builds the coordinator after this module.
  node(id: string): HandoffView | undefined;
  /** The work handed into a conversation, ended work included. */
  inThread(threadId: string): HandoffView[];
  language(threadId: string): string | undefined;
}

export function createOutsideLineage(deps: OutsideLineageDeps) {
  const { store } = deps;

  const marked = (threadId: string): boolean => {
    const bot = store.botByThread(threadId);
    return Boolean(bot && store.taskByThread(bot.id, threadId)?.outside);
  };
  /** Once only, and for good: nothing clears it. A room's thread has no record of its own: a payload posted into it is. */
  const mark = (threadId: string): void => {
    const bot = store.botByThread(threadId);
    const task = bot && store.taskByThread(bot.id, threadId);
    if (bot && task && !task.outside) store.patchTask(bot.id, threadId, { outside: true });
  };

  /** The conversations that handed this work on, however deep. */
  function handedFrom(nodeId: string | undefined): string[] {
    const sources: string[] = [];
    let node = nodeId ? deps.node(nodeId) : undefined;
    for (let steps = 0; node && steps < MAX_HOPS; steps++) {
      if (node.id !== nodeId) sources.push(node.threadId);
      if (node.id === node.rootId) break;
      node = deps.node(node.parentId ?? node.rootId);
    }
    return sources;
  }

  const eventRun = (threadId: string): boolean => { const run = deps.activeRun(threadId); return run !== null && outsideEvent(run); };

  /** An outside event drove the work this conversation's turn is doing: its run, or the request that turn started with.
   * Asked while that turn runs: between turns the request is the one before. */
  const eventTurn = (threadId: string): boolean => eventRun(threadId) || eventOrigin(deps.requestOrigin(threadId));

  /** Where an outside event confines what it drives. */
  const eventsConfined = (): boolean => deps.home && deps.team;

  /** Work an outside event started was handed into this conversation. */
  const eventWorkIn = (threadId: string): boolean => deps.inThread(threadId).some((node) => eventOrigin(node.origin));

  function outsideDrivenThread(threadId: string): boolean {
    const hasEvidence = (id: string) => marked(id) || eventTurn(id)
      || store.messagesFor(id).some(line => line.webhookPost)
      || eventWorkIn(id);
    if (hasEvidence(threadId)) return true;
    return deps.inThread(threadId).some(node => handedFrom(node.id).some(hasEvidence));
  }

  function cloudGuestDriven(threadId: string): boolean {
    if (!deps.home) return false;
    if (deps.confinedNow(threadId)) return true;
    const run = deps.activeRun(threadId);
    const writer = run ? deps.writer(run.routineId) : undefined;
    const outsideWriter = writer === CLOUD_OUTSIDE_KEY || deps.starters(threadId).includes(CLOUD_OUTSIDE_KEY);
    if (deps.team) return outsideWriter || outsideDrivenThread(threadId);
    if (deps.solo()) return outsideWriter;
    if (deps.guestOpened(threadId)) return true;
    if (writer && !deps.ownerPerson(writer)) return true;
    if (!store.groupByThread(threadId)) return false;
    const person = store.messagesFor(threadId).findLast((line) => line.role === "user" && !line.peerAsk && line.sender?.id)?.sender?.id;
    return person !== undefined && !deps.ownerPerson(person);
  }

  const cloudGuestDrivenHandoff = (nodeId: string | undefined, origin?: WorkOrigin): boolean => deps.home &&
    ((eventsConfined() && (eventOrigin(origin) || eventOrigin(nodeId ? deps.node(nodeId)?.origin : undefined))) || handedFrom(nodeId).some(cloudGuestDriven));

  /** Where the confinement rests on the conversation's own records, a thread opened from it would start with none, at the bot's own level. */
  const outsideWorkStaysHere = (threadId: string): boolean => cloudGuestDriven(threadId) && (deps.team || deps.solo());

  /** The one rule for every reach: confined work goes nowhere that is not confined already, or that holds an outside event's work. */
  const mayReach = (fromThreadId: string, toThreadId: string): boolean =>
    !cloudGuestDriven(fromThreadId) || cloudGuestDriven(toThreadId) || (eventsConfined() && eventWorkIn(toThreadId));

  /** A routine's runs are confined as this conversation is, so a confined turn may start it. */
  const routineRunsConfined = (routineId: string): boolean => {
    const writer = deps.writer(routineId);
    if (writer === CLOUD_OUTSIDE_KEY) return true;
    return !deps.team && !deps.solo() && !deps.ownerPerson(writer);
  };

  const routineFromOutside = (threadId: string): boolean =>
    deps.home && (outsideDrivenThread(threadId) || outsideWorkStaysHere(threadId));

  function confinedWork(threadId: string): boolean {
    if (cloudGuestDriven(threadId)) return true;
    if (!eventsConfined()) return false;
    const run = deps.lastRun(threadId);
    return run !== null && outsideEvent(run);
  }

  const handsNoLevel = (threadId: string): boolean => outsideDrivenThread(threadId) || cloudGuestDriven(threadId);

  function carry(fromThreadId: string, toThreadId: string): void {
    if (handsNoLevel(fromThreadId)) mark(toThreadId);
  }

  function confinedKey(threadId: string) {
    const run = deps.activeRun(threadId);
    const writer = run ? deps.writer(run.routineId) : undefined;
    if (run && writer === CLOUD_OUTSIDE_KEY) return ROUTINE_FROM_OUTSIDE;
    if (deps.team && (eventTurn(threadId) || eventWorkIn(threadId))) return TURN_FROM_OUTSIDE;
    if (deps.team && outsideDrivenThread(threadId)) return CONVERSATION_FROM_OUTSIDE;
    return run && !deps.ownerPerson(writer) ? ROUTINE_FROM_BEFORE : CONVERSATION_FROM_BEFORE;
  }

  function confinedWhy(threadId: string): string {
    return serverLine(deps.language(threadId), confinedKey(threadId));
  }

  function guestEngineRefusal(threadId: string): string {
    const language = deps.language(threadId);
    return confinedKey(threadId) !== CONVERSATION_FROM_BEFORE
      ? serverLine(language, "server.outside.engineRefusal", { why: confinedWhy(threadId) })
      : serverLine(language, "server.outside.engineRefusalOldConversation");
  }

  /** A person's own line in a conversation outside work reached: once, in their words, why the bot works without its shell here. */
  function personLineConfined(threadId: string): void {
    if (!deps.team || !outsideDrivenThread(threadId)) return;
    const line = serverLine(deps.language(threadId), "server.outside.confinedHere");
    if (store.messagesFor(threadId).some((message) => message.kind === "activity" && message.tool?.name === line)) return;
    store.appendMessage(threadId, { role: "bot", kind: "activity", tool: { name: line, ok: true } });
  }

  /** At every start: what ran without a record of its own, or was still in flight, keeps its lineage. */
  function settle(runs: readonly RoutineRun[], eventChat: (run: RoutineRun) => string | undefined): void {
    for (const run of runs) {
      if (!outsideEvent(run)) continue;
      // Off a Cloud a wait's follow-up runs in the person's own chat.
      if (run.threadId && (deps.home || run.eventSource !== "wait")) mark(run.threadId);
      const chat = eventChat(run);
      if (chat) mark(chat);
    }
    for (const node of deps.active()) {
      if (eventOrigin(node.origin) || handedFrom(node.id).some((threadId) => outsideDrivenThread(threadId))) mark(node.threadId);
    }
  }

  return {
    mark, carry, settle, outsideDrivenThread, personLineConfined,
    mayReach, handsNoLevel, routineRunsConfined, routineFromOutside, eventRun, eventTurn, confinedWork,
    cloudGuestDriven, cloudGuestDrivenHandoff, outsideWorkStaysHere, confinedWhy, guestEngineRefusal,
  };
}
