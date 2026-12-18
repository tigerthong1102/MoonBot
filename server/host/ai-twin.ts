import type { TwinLookupVerification } from "../../shared/ai-twin.ts";
import { createSavedConflictFacts, savedTwinConflicts, summarizeTwinConflicts } from "./ai-twin-saved-conflicts.ts";
import { createSavedDesktopProofs } from "./ai-twin-saved-desktop.ts";
import { createDesktopLinearHistory } from "./ai-twin-linear-desktop.ts";
import { isTwinTurnMetadata } from "../twin-turn-metadata.ts";
import { collectTwinHistoryActors, createTwinOwnerHistoryCheckpoints } from "../ai-twin-owner-history.ts";
import { createTwinEvidenceCheckpoints, twinEvidenceBatch, type TwinEvidenceBatch, type TwinEvidenceAuthority } from "./ai-twin-evidence-checkpoints.ts";
import { createTwinPersonalSourceDiscovery } from "./ai-twin-personal-sources.ts";
import { MAX_TWIN_HISTORY_MESSAGES } from "../twin-evidence-limits.ts";
import { fingerprintDesktopTwinRows, type TwinReceiptFingerprint } from "../desktop-twin-provenance.ts";
import { twinSourceIndex, type ReviewedTwinSource, type TwinExampleSource } from "../ai-twin-lesson-sources.ts";
import { createHash, randomUUID } from "node:crypto";
import { kenRoomStatus } from "../ken-room-status.ts";
import { createAiTwinStore } from "../ai-twin.ts";
import { indirectTwinMessage, unresolvedIndirectTwinEvidence, hasExplicitTwinCorrection, hasInlineTwinAnswer, hasMultipleTwinAnswers, hasTwinAnswerMarker, hasTwinQuestionAncestor, hasAmbiguousTwinAnswerQuestion, hasUnlabeledTwinPair, hasUnboundTwinAnswer, hasWrappedTwinQuestion, isIndependentTwinQuestion, isTwinAcknowledgment, MAX_TWIN_EVIDENCE_ROWS, recentTwinStyle, TWIN_STYLE_SAMPLE_LIMIT, twinEvidenceHash, twinHasMultipleQuestions, twinHasQuestionMarker, twinLearningSample, twinLearningText, twinLearningView, twinSourceRows, twinSupplementalEvidence, type TwinLearningRow } from "../ai-twin-learning.ts";
import { twinLessonKey } from "../ai-twin-lessons.ts";
import { sinceFreshStart } from "../fresh-start.ts";
import { redactSecretsInText } from "../redact.ts";
import { heldSecretPolicyRevision, holdsCredential } from "../../shared/redact.ts";
import { containsTwinCredential } from "../../shared/ai-twin-sensitive.ts";
import type { ChannelQueueItem, QueuedTwinReply } from "../channel-queue.ts";
import type { SessionRecord } from "../sessions.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createAiTwinRoutes } from "../routes/ai-twin.ts";
import type { ChannelRouteDeps } from "../routes/channels.ts";
import type { BotRecord, GroupRecord, Message, Store, TaskRecord } from "../store.ts";

type Visibility = { bot(id: string): boolean; thread(id: string): boolean; group(id: string): boolean };
type TwinRoutes = Parameters<typeof createAiTwinRoutes>[0];
type LearningSnapshot = { sources: Map<string, { path: Message[] | null; owner: boolean; deniedReceipts?: boolean; digest?: string; authority?: TwinEvidenceAuthority }>; bytes: number; exhausted?: boolean; changedTranscript?: boolean; personal?: TwinEvidenceBatch; savedScan?: TwinEvidenceBatch & { unsupported: Set<string>; remainingAnchors: number; remainingBytes: number; raw: { rows: number; bytes: number }; unretainedSummary?: boolean } };
const MAX_TWIN_EVIDENCE_MESSAGES = MAX_TWIN_HISTORY_MESSAGES;
const MAX_TWIN_SNAPSHOT_BYTES = 16 * 1024 * 1024;
// A semantic preview may verify twice, draft once, and recheck source authority
// before and after each dispatch. Bound all passes independently of lesson count.
const MAX_TWIN_REQUEST_BYTES = 16 * MAX_TWIN_SNAPSHOT_BYTES;
const MAX_TWIN_REQUEST_ANCHORS = 1_024;

function evidenceBytesAvailable(snapshot?: LearningSnapshot) {
  return Math.min(MAX_TWIN_SNAPSHOT_BYTES - (snapshot?.bytes ?? 0), snapshot?.savedScan?.remainingBytes ?? Infinity);
}

function chargeEvidence(snapshot: LearningSnapshot, bytes: number) {
  const fits = bytes <= evidenceBytesAvailable(snapshot);
  if (snapshot.savedScan) snapshot.savedScan.remainingBytes = Math.max(0, snapshot.savedScan.remainingBytes - bytes);
  if (fits) snapshot.bytes += bytes;
  else {
    snapshot.exhausted = true;
    if (snapshot.savedScan) snapshot.savedScan.status ??= "scanning";
  }
  return fits;
}

const containsProtected = (text: string) => [text, text.normalize("NFC").replace(/\r\n?/gu, "\n")].some(value => containsTwinCredential(value) || holdsCredential(value) || redactSecretsInText(value) !== value);

export function createAiTwinHost(deps: {
  enabled: boolean;
  review?: TwinRoutes["review"];
  routineAssignments?: TwinRoutes["routineAssignments"];
  desktop: boolean;
  dataDir: string;
  workspace: string;
  store: Store;
  preview: TwinRoutes["preview"];
  zaloRecipe?: TwinRoutes["zaloRecipe"];
  blocked: () => boolean;
  liveSession: (auth: RequestAuth) => boolean;
  sessionRecord: (id: string) => SessionRecord | null;
  visible: (auth: RequestAuth) => Visibility;
  assertUnattended?: (id: string) => void;
  mayLearn: () => boolean;
  desktopProof?: { enrollExistingSources?(selected: readonly string[], epoch?: string): void; sourceCurrent?(thread: string): boolean; fileCurrent?(): boolean | undefined; grantFingerprint?(epoch: string): string; personal(): boolean; witness?(): string | undefined; provesFingerprints?(epoch: string, thread: string, rows: readonly TwinReceiptFingerprint[]): boolean; retainEpoch(epoch?: string): void; ownsThread(epoch: string, bot: string, thread: string): boolean; forgetThread(thread: string): void; proves(epoch: string, thread: string, rows: readonly Message[]): boolean };
  verifiedAutomaticLearning?: () => boolean;
  requiresCompleteOwnerHistory?: () => boolean;
  verifiedHistoryOwners?: (thread: string, actors: ReadonlySet<string>) => boolean;
  ownerThread: (threadId: string, completeHistory?: readonly Message[]) => boolean;
  ownerLine: (person?: string) => boolean;
  roomReady: (room: GroupRecord) => boolean;
  roomSendRefused: (auth: RequestAuth, threadId: string) => string | null;
  sender: ChannelRouteDeps["messageSender"];
}) {
  const { store, desktop } = deps;
  const verifiedAutomaticLearning = deps.verifiedAutomaticLearning ?? (() => Boolean(deps.enabled && desktop && deps.desktopProof?.personal() && deps.mayLearn()));
  const mayLearn = () => deps.mayLearn() && (!desktop || !deps.desktopProof || deps.desktopProof.personal());
  let watched: Set<string> | undefined;
  const desktopHistory = createDesktopLinearHistory();
  const savedProofs = createSavedDesktopProofs();
  const conflictFacts = createSavedConflictFacts();
  const longHistory = createTwinOwnerHistoryCheckpoints();
  const checkpoints = createTwinEvidenceCheckpoints();
  const discovery = createTwinPersonalSourceDiscovery();
  let lastPhoneGrants: string | undefined;
  const refreshWatched = () => {
    watched = undefined;
    savedProofs.clear(); conflictFacts.clear();
    discovery.reset();
    checkpoints.clear();
    const consent = privateStore.reviewContext();
    deps.routineAssignments?.changed(consent.twin);
    if (desktop && consent.twin && !consent.twin.paused && mayLearn() && deps.desktopProof?.fileCurrent?.() === true) {
      for (const thread of consent.sourceIds) deps.desktopProof.sourceCurrent?.(thread);
    }
    if (!consent.allPersonal || consent.twin?.paused) { longHistory.clear(); desktopHistory.clear(); }
    if (desktop && verifiedAutomaticLearning()) deps.desktopProof?.retainEpoch(consent.scopeEpoch);
  };
  const privateStore = createAiTwinStore(deps.dataDir, deps.workspace, undefined, refreshWatched);
  let legacySourcesReady = true;
  if (deps.enabled && desktop && deps.desktopProof?.enrollExistingSources) {
    try {
      const consent = privateStore.reviewContext();
      if (consent.twin && deps.desktopProof.fileCurrent?.() === true) {
        deps.desktopProof.enrollExistingSources(consent.sourceIds, consent.allPersonal ? consent.scopeEpoch : undefined);
      }
    } catch { legacySourcesReady = false; }
  }
  const boot = randomUUID();
  const revokedDevices = new Set<string>();
  const desktopOwner = (auth: RequestAuth) => auth.kind === "loopback" && auth.desktopOwner === true && !auth.companionDevice;
  const signedIn = (auth: RequestAuth) => auth.kind === "session" && auth.via !== "ticket" && deps.liveSession(auth);
  const owner = (auth: RequestAuth) => deps.enabled && (desktop ? desktopOwner(auth) : signedIn(auth) && auth.scopes.includes("admin"));
  const phone = (auth: RequestAuth) => deps.enabled && desktop && auth.kind === "loopback" && Boolean(auth.companionDevice && !revokedDevices.has(auth.companionDevice));

  function eligible(visible: Visibility, bot: BotRecord, task: TaskRecord): boolean {
    return visible.bot(bot.id) && visible.thread(task.threadId) && !task.botApi && !task.outside && !store.groupByThread(task.threadId) && !task.archivedAt && !task.routineRunId && !task.openedBy;
  }

  function threadRows(thread: string, recent = false, evidence = false, checkedPath?: Message[], proof = false): TwinLearningRow[] {
    const path = checkedPath ?? (evidence ? store.boundedActivePath(thread, MAX_TWIN_EVIDENCE_MESSAGES, 16_384) : store.activePath(thread));
    if (!path) return [{ thread, message: "#limit", text: "\u0000", ts: 0, evidenceOnly: true, incompleteEvidence: true }];
    const lines = sinceFreshStart(path);
    if (evidence && lines.length > MAX_TWIN_EVIDENCE_MESSAGES) return [{ thread, message: "#limit", text: "\u0000", ts: 0, evidenceOnly: true, incompleteEvidence: true }];
    const byId = new Map(lines.map(line => [line.id, line]));
    const questionAncestors = new WeakMap<Message, boolean>();
    const referenced = new Set(evidence && !proof ? lines.flatMap(line => line.replyToId && byId.get(line.replyToId)?.role !== "bot" && !isTwinAcknowledgment(line.text ?? "") && !isIndependentTwinQuestion(line.text ?? "") && deps.ownerLine(line.sender?.id) && twinLearningText({ ...line, text: "Eligible owner evidence." }, byId.get(line.replyToId), true) ? [line.replyToId] : []) : []);
    const rows: TwinLearningRow[] = [];
    for (let index = lines.length - 1; index >= 0; index--) {
      const line = lines[index]!;
      if (indirectTwinMessage(line)) {
        if (evidence && !proof && unresolvedIndirectTwinEvidence(line, referenced)) {
          rows.push({ thread, message: line.id, text: "\u0000", ts: line.at, evidenceOnly: true, incompleteEvidence: true });
        }
        continue;
      }
      if (!deps.ownerLine(line.sender?.id)) {
        if (evidence && referenced.has(line.id)) rows.push({ thread, message: line.id, text: "\u0000", ts: line.at, evidenceOnly: true, incompleteEvidence: true });
        continue;
      }
      const parent = line.replyToId ? byId.get(line.replyToId) : undefined;
      const mayCorrectQuestion = evidence && !proof && parent?.role !== "bot" && hasTwinQuestionAncestor(parent, id => { const ancestor = byId.get(id); return ancestor?.role === "bot" ? undefined : ancestor; }, questionAncestors);
      if (evidence && !proof && line.text && hasUnboundTwinAnswer(line.text, mayCorrectQuestion) &&
          twinLearningText({ ...line, text: "Eligible owner evidence." }, parent, true)) {
        rows.push({ thread, message: line.id, text: "\u0000", ts: line.at, evidenceOnly: true, incompleteEvidence: true });
        continue;
      }
      if (evidence && !proof && parent?.role === "bot" && line.text && line.text.length > 2_000 && !referenced.has(line.id) && !twinHasQuestionMarker(line.text) && !hasUnlabeledTwinPair(line.text) && !hasInlineTwinAnswer(line.text, mayCorrectQuestion && (!isIndependentTwinQuestion(line.text) || hasExplicitTwinCorrection(line.text)))) continue;
      if (proof) {
        const text = twinLearningText(line, parent);
        if (text) rows.push({ thread, message: line.id, text, ts: line.at, replyToId: line.replyToId });
        if (recent && rows.length === TWIN_STYLE_SAMPLE_LIMIT) break;
        continue;
      }
      if (evidence && line.text && (hasWrappedTwinQuestion(line.text) || hasUnlabeledTwinPair(line.text) || (mayCorrectQuestion && hasAmbiguousTwinAnswerQuestion(line.text)) || hasInlineTwinAnswer(line.text, mayCorrectQuestion && (!isIndependentTwinQuestion(line.text) || hasExplicitTwinCorrection(line.text)))) && twinLearningText({ ...line, text: "Eligible owner evidence." }, parent, true)) rows.push({ thread, message: line.id, text: "\u0000", ts: line.at, evidenceOnly: true, incompleteEvidence: true });
      if (evidence && line.text && hasMultipleTwinAnswers(line.text) && twinLearningText({ ...line, text: "Eligible owner evidence." }, parent, true)) rows.push({ thread, message: line.id, text: "\u0000", ts: line.at, evidenceOnly: true, incompleteEvidence: true });
      const text = twinLearningText(line, parent, evidence);
      if (!text && evidence && line.text && line.text.length > 2_000 && !line.replyToId && !referenced.has(line.id) && !twinHasQuestionMarker(line.text)) continue;
      if (!text && evidence && line.text && twinLearningText({ ...line, text: "Eligible owner evidence." }, parent, true)) {
        const row = { thread, message: line.id, text: "\u0000", ts: line.at, evidenceOnly: true as const };
        if (line.text.length > 2_000 || containsProtected(line.text)) rows.push({ ...row, incompleteEvidence: true });
        else {
          const supplemental = twinSupplementalEvidence(row, line.text);
          if (referenced.has(line.id) || (twinHasQuestionMarker(line.text) && hasTwinAnswerMarker(line.text)) || (line.replyToId && hasTwinAnswerMarker(line.text, true))) rows.push({ ...row, incompleteEvidence: true });
          else if (supplemental.length || twinHasMultipleQuestions(line.text)) rows.push({ ...row, ...(twinHasMultipleQuestions(line.text) ? { multipleQuestions: true as const } : {}) });
          rows.push(...supplemental);
        }
      } else if (!text && evidence && referenced.has(line.id)) rows.push({ thread, message: line.id, text: "\u0000", ts: line.at, evidenceOnly: true, incompleteEvidence: true });
      if (evidence && rows.length > MAX_TWIN_EVIDENCE_ROWS) return [{ thread, message: "#limit", text: "\u0000", ts: 0, evidenceOnly: true, incompleteEvidence: true }];
      const evidenceOnly = evidence && Boolean(text && (text === "\u0000" || text === "A: \u0000" || text.endsWith("\nA: \u0000") || (text.endsWith("\nA:") && !twinLearningSample(line.text, true))));
      if (!text || (recent && (evidenceOnly || text.length < 12))) continue;
      const protectedSecret = evidenceOnly && (line.text!.length > 2_000 || containsProtected(line.text!));
      const unresolvedEvidence = evidenceOnly && ((referenced.has(line.id) && (text === "\u0000" || text === "A: \u0000")) || Boolean(line.replyToId && (parent?.role !== "bot" || isIndependentTwinQuestion(line.text!)) && /[\r\n]/u.test(line.text!)));
      rows.push({ thread, message: line.id, text, ts: line.at, replyToId: parent?.role === "bot" ? undefined : line.replyToId, ...(evidence && !protectedSecret && twinHasMultipleQuestions(line.text!) ? { multipleQuestions: true as const } : {}), ...(evidenceOnly ? { evidenceOnly: true as const, ...(protectedSecret || unresolvedEvidence ? { incompleteEvidence: true as const } : { evidenceHash: twinEvidenceHash(line.text!) }) } : {}) });
      if (evidenceOnly && !protectedSecret) rows.push(...twinSupplementalEvidence(rows[rows.length - 1]!, line.text!));
      if (evidence && rows.length > MAX_TWIN_EVIDENCE_ROWS) return [{ thread, message: "#limit", text: "\u0000", ts: 0, evidenceOnly: true, incompleteEvidence: true }];
      if (recent && rows.length === TWIN_STYLE_SAMPLE_LIMIT) break;
    }
    return rows;
  }

  function linePolicy(actors: ReadonlySet<string>): string {
    return [undefined, ...actors].map(actor => deps.ownerLine(actor) ? "1" : "0").join("");
  }

  const transcriptCurrent = () => legacySourcesReady && (!desktop || !deps.desktopProof?.fileCurrent || deps.desktopProof.fileCurrent() === true);
  function evidenceWitness(epoch?: string) {
    const proof = deps.desktopProof, witness = proof?.witness?.();
    return witness && epoch && proof?.grantFingerprint ? JSON.stringify([witness, proof.grantFingerprint(epoch)]) : witness;
  }

  function learnedRows(auth: RequestAuth, sources: readonly string[], recent = false, evidence = false, proof = false, snapshot?: LearningSnapshot, omitBotText = false): TwinLearningRow[] {
    if (!sources.length || !mayLearn()) return [];
    const visible = deps.visible(auth);
    const currentSnapshot: LearningSnapshot | undefined = snapshot ?? (evidence ? { sources: new Map(), bytes: 0 } : undefined);
    const desktopConsent = desktop && deps.desktopProof && verifiedAutomaticLearning() ? privateStore.reviewContext() : undefined;
    const scope = desktopConsent?.allPersonal ? desktopConsent.scopeEpoch : undefined;
    const grant = scope && deps.desktopProof?.grantFingerprint?.(scope);
    const unavailable = () => {
      if (currentSnapshot) currentSnapshot.changedTranscript = true;
      if (currentSnapshot?.personal) currentSnapshot.personal.status = "too_large";
      if (currentSnapshot?.savedScan) currentSnapshot.savedScan.status = "too_large";
      return sources.map(thread => ({ thread, message: "#limit", text: "\u0000", ts: 0, evidenceOnly: true as const, incompleteEvidence: true as const }));
    };
    if (!transcriptCurrent()) return unavailable();
    const checkedSources = new Set<string>();
    const rows = sources.flatMap<TwinLearningRow>((thread) => {
      const bot = store.botByThread(thread);
      const task = bot && store.taskByThread(bot.id, thread);
      if (!bot || !task || !eligible(visible, bot, task)) return [];
      const desktopEpoch = automaticDesktopEpoch(thread, desktopConsent);
      if (desktopEpoch && !deps.desktopProof!.ownsThread(desktopEpoch, bot.id, thread)) return [];
      if (desktop && deps.desktopProof?.sourceCurrent?.(thread) === false) {
        if (currentSnapshot) currentSnapshot.changedTranscript = true;
        if (currentSnapshot?.savedScan) currentSnapshot.savedScan.status = "too_large";
        return unavailable();
      }
      checkedSources.add(thread);
      if (!evidence) return deps.ownerThread(thread) ? threadRows(thread, recent, false, undefined, proof) : [];
      const batch = currentSnapshot?.personal;
      if (batch?.status) return [];
      const mode = recent ? "recent" : proof ? "proof" : "evidence";
      if (batch && !currentSnapshot?.sources.has(thread)) {
        const cached = checkpoints.authorizedRows(thread, mode, batch, authority => {
          if (authority.kind === "manual") return Boolean(desktop && !desktopEpoch && deps.ownerThread(thread) &&
            evidenceWitness(desktopEpoch) === authority.witness && linePolicy(authority.actors) === authority.linePolicy);
          if (authority.kind === "desktop-denied") return Boolean(desktopEpoch && desktopEpoch === authority.epoch &&
            evidenceWitness(desktopEpoch) === authority.witness && linePolicy(new Set()) === authority.linePolicy);
          if (authority.kind === "desktop") return Boolean(desktopEpoch && desktopEpoch === authority.epoch &&
            evidenceWitness(desktopEpoch) === authority.witness && linePolicy(new Set()) === authority.linePolicy &&
            deps.ownerThread(thread) && deps.desktopProof?.provesFingerprints?.(desktopEpoch, thread, authority.rows) &&
            evidenceWitness(desktopEpoch) === authority.witness);
          return Boolean(!desktopEpoch && deps.verifiedHistoryOwners?.(thread, authority.actors) && linePolicy(authority.actors) === authority.linePolicy);
        });
        if (cached) return cached;
      }
      let checked = currentSnapshot?.sources.get(thread);
      if (!checked) {
        if (currentSnapshot?.exhausted) return [{ thread, message: "#limit", text: "\u0000", ts: 0, evidenceOnly: true as const, incompleteEvidence: true as const }];
        const desktopKnown = desktopEpoch && desktopHistory.known(thread);
        if (desktopEpoch && !desktopKnown && currentSnapshot?.savedScan && currentSnapshot.savedScan.remainingMessages < MAX_TWIN_EVIDENCE_MESSAGES) {
          currentSnapshot.savedScan.status ??= "scanning";
          return [];
        }
        if (batch && desktopEpoch && !desktopKnown && batch.remainingMessages < MAX_TWIN_EVIDENCE_MESSAGES) {
          batch.status = batch.redaction !== null && evidenceWitness(desktopEpoch) ? "scanning" : "too_large";
          return [];
        }
        if (batch && !batch.remainingMessages) {
          batch.status = desktop && batch.redaction !== null && evidenceWitness(desktopEpoch) ? "scanning" : "too_large";
          return [];
        }
        const messageLimit = Math.min(MAX_TWIN_EVIDENCE_MESSAGES, batch?.remainingMessages ?? MAX_TWIN_EVIDENCE_MESSAGES);
        const requireComplete = Boolean(desktopEpoch) || deps.requiresCompleteOwnerHistory?.() === true || Boolean(batch && deps.verifiedHistoryOwners);
        const desktopWitness = desktop && (batch || desktopEpoch) ? evidenceWitness(desktopEpoch) : undefined;
        let pagedFingerprints: TwinReceiptFingerprint[] | undefined;
        let history: Message[] | undefined;
        const longOwner = !desktopEpoch && requireComplete && !task.botApi && !task.outside && verifiedAutomaticLearning()
          && (batch || (longHistory.complete(thread) && privateStore.reviewContext().allPersonal)) ? deps.verifiedHistoryOwners : undefined;
        let path = desktopKnown || (longOwner && longHistory.known(thread)) ? null : omitBotText && !requireComplete
          ? store.boundedActivePath(thread, messageLimit, 16_384, false, undefined, true, currentSnapshot?.savedScan?.raw)
          : store.boundedActivePath(thread, messageLimit, 16_384, requireComplete, requireComplete ? rows => { history = rows; } : undefined, false, currentSnapshot?.savedScan?.raw);
        const raw = currentSnapshot?.savedScan?.raw;
        if (!path && raw && (!raw.rows || !raw.bytes)) {
          currentSnapshot!.savedScan!.status = "too_large";
          return unavailable();
        }
        let archiveOwner = false;
        if (requireComplete && !history) {
          path = null;
          if (longOwner) {
            const recent = store.boundedRecentTwinPath(thread, Math.min(256, messageLimit));
            const result = longHistory.check(thread, (cursor, limit) => store.twinOwnerHistoryPage(thread, cursor, limit), actors => longOwner(thread, actors), batch);
            if (result === "scanning" && batch) { batch.status = "scanning"; return []; }
            if (result === "denied") { checkpoints.forget(thread); return []; }
            if (result === "ready") {
              const linear = longHistory.linear(thread);
              if (!recent && linear && batch && linear.users.size > batch.remainingMessages) { batch.status = "scanning"; return []; }
              path = recent ?? (linear ? store.twinLinearEvidence(thread, linear.last, linear.users) : null);
              archiveOwner = Boolean(path);
            }
          }
        }
        if (desktopEpoch && !path && desktopWitness && !deps.requiresCompleteOwnerHistory?.() && deps.desktopProof?.provesFingerprints) {
          const redaction = batch ? batch.redaction : heldSecretPolicyRevision();
          if (redaction !== null) {
            const proof = deps.desktopProof;
            const scan = batch ?? currentSnapshot?.savedScan;
            if (!proof.personal() || task.botApi || task.outside || !deps.ownerThread(thread)) {
              desktopHistory.forget(thread);
              currentSnapshot?.sources.set(thread, { path: [], owner: false });
              return [];
            }
            if (scan && !desktopKnown) scan.remainingMessages = Math.max(0, scan.remainingMessages - messageLimit);
            const result = desktopHistory.check(thread, desktopEpoch, desktopWitness, redaction,
              (cursor, limit) => store.twinOwnerHistoryPage(thread, cursor, limit),
              (last, ids, fresh) => store.desktopLinearEvidence(thread, last, ids, fresh, evidenceBytesAvailable(currentSnapshot)),
              rows => proof.provesFingerprints!(desktopEpoch, thread, rows),
              () => verifiedAutomaticLearning() && proof.personal() && deps.mayLearn() && privateStore.desktopProofEpoch() === desktopEpoch &&
                transcriptCurrent() && evidenceWitness(desktopEpoch) === desktopWitness && heldSecretPolicyRevision() === redaction &&
                eligible(deps.visible(auth), bot, task) && !task.botApi && !task.outside && proof.ownsThread(desktopEpoch, bot.id, thread) &&
                deps.ownerThread(thread), scan, Boolean(currentSnapshot?.savedScan));
            if (result.status === "too_large" && desktopHistory.unsupported(thread)) currentSnapshot?.savedScan?.unsupported.add(thread);
            if (result.status === "ready") { path = result.path; pagedFingerprints = result.fingerprints; }
            else if (result.status === "denied") { currentSnapshot?.sources.set(thread, { path: [], owner: false }); return []; }
            else if (batch) { batch.status = result.status; return []; }
            else if (scan) { scan.status ??= result.status; return []; }
          }
        }
        if (batch && desktopEpoch && !path) { batch.status = "too_large"; return []; }
        if (batch && !pagedFingerprints) {
          const count = Math.min(messageLimit, (history ?? path)?.length ?? messageLimit);
          if (count > batch.remainingMessages) { batch.status = "scanning"; return []; }
          batch.remainingMessages -= count;
        }
        const desktopUsers = desktopEpoch && history ? history.filter(row => row.role === "user") : undefined;
        if (currentSnapshot?.savedScan && history && desktopUsers) {
          const cost = history.length + desktopUsers.length;
          if (cost > currentSnapshot.savedScan.remainingMessages) {
            currentSnapshot.savedScan.remainingMessages = 0;
            currentSnapshot.savedScan.status ??= "scanning";
            return [];
          }
          currentSnapshot.savedScan.remainingMessages -= cost;
        }
        const userIds = new Set(desktopUsers?.map(row => row.id));
        const verified = !desktopEpoch || pagedFingerprints || (history && desktopUsers && history.every(row =>
          isTwinTurnMetadata(row, userIds, bot.id, thread) || ((row.role === "user" || row.role === "bot" || row.role === "system") &&
          (row.kind === "text" || row.kind === "compaction") && !row.card && !row.peerAsk && !row.automation && !row.webhookPost && !row.routineRun)) &&
          deps.desktopProof!.proves(desktopEpoch, thread, desktopUsers));
        if (path && (!verified || (!archiveOwner && !deps.ownerThread(thread, history)))) {
          currentSnapshot?.sources.set(thread, { path: [], owner: false, deniedReceipts: Boolean(desktopUsers?.length && !verified) });
          if (batch && desktopEpoch && desktopWitness && desktopWitness === evidenceWitness(desktopEpoch)) {
            return checkpoints.rows(thread, desktopWitness, mode, batch,
              { kind: "desktop-denied", epoch: desktopEpoch, witness: desktopWitness, linePolicy: linePolicy(new Set()) }, () => []);
          }
          if (batch) checkpoints.forget(thread);
          return [];
        }
        if (path) {
          path = sinceFreshStart(path);
          if (desktopEpoch) path = path.filter(row => row.kind !== "activity" && row.kind !== "digest");
        }
        let bytes = 0;
        const hash = batch ? createHash("sha256") : undefined;
        if (path && currentSnapshot) for (const message of path) {
          const json = JSON.stringify(message);
          bytes += Buffer.byteLength(json);
          if (hash) hash.update(deps.ownerLine(message.sender?.id) ? "1" : "0").update(json);
          if (bytes > evidenceBytesAvailable(currentSnapshot)) break;
        }
        if (path && currentSnapshot && !chargeEvidence(currentSnapshot, bytes)) path = null;
        let authority: TwinEvidenceAuthority | undefined;
        if (batch && path && deps.verifiedHistoryOwners) {
          const actors = archiveOwner ? longHistory.actors(thread) : new Set<string>();
          if (actors && (archiveOwner || (history && collectTwinHistoryActors(history, actors))) && deps.verifiedHistoryOwners(thread, actors)) {
            authority = { kind: "history", actors, linePolicy: linePolicy(actors) };
          }
        }
        const fingerprints = pagedFingerprints ?? (desktopUsers && deps.desktopProof?.provesFingerprints && fingerprintDesktopTwinRows(desktopUsers));
        if (batch && path && desktopEpoch && fingerprints && desktopWitness && desktopWitness === evidenceWitness(desktopEpoch)) {
          authority = { kind: "desktop", epoch: desktopEpoch, witness: desktopWitness, rows: fingerprints, linePolicy: linePolicy(new Set()) };
        }
        if (batch && path && desktop && !desktopEpoch && desktopWitness && desktopWitness === evidenceWitness(desktopEpoch)) {
          const actors = new Set(path.flatMap(row => row.sender?.id ? [row.sender.id] : []));
          authority = { kind: "manual", witness: desktopWitness, actors, linePolicy: linePolicy(actors) };
        }
        checked = { path, owner: Boolean(path), digest: hash?.digest("hex"), authority };
        currentSnapshot?.sources.set(thread, checked);
      }
      if (!checked.path) return [{ thread, message: "#limit", text: "\u0000", ts: 0, evidenceOnly: true as const, incompleteEvidence: true as const }];
      if (!checked.owner) return [];
      const path = checked.path;
      if (batch && checked.digest) {
        const authority = checked.authority;
        const rows = checkpoints.rows(thread, checked.digest, mode, batch, authority, () => threadRows(thread, recent, true, path, proof));
        if (!recent && evidence && !proof && !omitBotText && authority?.kind === "desktop" && authority.rows[0] && !batch.status &&
            authority.witness === evidenceWitness(authority.epoch)) {
          const stamp = savedProofStamp(auth, thread, authority.epoch);
          if (stamp && !conflictFacts.get(thread, stamp)) conflictFacts.put(thread, stamp, summarizeTwinConflicts(thread, rows), authority.rows[0]);
        }
        return rows;
      }
      return threadRows(thread, recent, true, path, proof);
    });
    const stillCurrent = !desktop || [...checkedSources].every(thread => deps.desktopProof?.sourceCurrent?.(thread) !== false);
    return stillCurrent && transcriptCurrent() && (!scope || grant === deps.desktopProof?.grantFingerprint?.(scope)) ? rows : unavailable();
  }

  function automaticDesktopEpoch(thread: string, consent = desktop && deps.desktopProof && verifiedAutomaticLearning() ? privateStore.reviewContext() : undefined): string | undefined {
    if (!consent?.allPersonal || consent.twin?.paused || consent.sourceIds.includes(thread)) return;
    return consent.scopeEpoch ?? "unverified";
  }

  function bindDesktopSource(source: TwinExampleSource | undefined) {
    const epoch = source && automaticDesktopEpoch(source.thread);
    return source && epoch ? { ...source, digest: createHash("sha256").update(epoch + ":" + source.digest).digest("hex") } : source;
  }

  function sourceIndex(auth: RequestAuth, threads: readonly string[], bounded = false, snapshot: LearningSnapshot = { sources: new Map(), bytes: 0 }) {
    const rows = twinSourceRows(learnedRows(auth, threads, false, bounded, bounded, snapshot, bounded));
    const index = twinSourceIndex(rows);
    const conflicts = new Set<string>(), incomplete = new Set<string>();
    for (const thread of threads) {
      const checked = snapshot.sources.get(thread);
      if (!desktopHistory.known(thread) || !checked?.owner || !checked.path || !automaticDesktopEpoch(thread)) continue;
      const keys = new Map(rows.filter(row => row.thread === thread).map(row => [thread + ":" + row.message, new Set<string>()]));
      const review = twinLearningView([], [], threadRows(thread, false, true, checked.path), undefined, { keys, conflicts });
      if (review.incompleteSources?.length) incomplete.add(thread);
    }
    return (thread: string, message: string) => incomplete.has(thread) || conflicts.has(thread + ":" + message) ? undefined : bindDesktopSource(index(thread, message));
  }

  function learnedStyle(auth: RequestAuth, sources: readonly string[], snapshot?: LearningSnapshot, requireComplete = false) {
    const selected = desktop && deps.desktopProof ? new Set(privateStore.reviewContext().sourceIds) : undefined;
    const styleSources = selected ? sources.filter(thread => !selected.has(thread)) : sources;
    const rows = learnedRows(auth, styleSources, true, true, true, snapshot);
    if (requireComplete && rows.some(row => row.incompleteEvidence)) return undefined;
    return recentTwinStyle(rows);
  }

  function learningSnapshot(automatic: { task: TaskRecord }[] | undefined, explicit: readonly string[]): LearningSnapshot {
    const needsBatch = automatic && (!desktop || !deps.desktopProof || automatic.some(({ task }) => !explicit.includes(task.threadId)));
    return { sources: new Map(), bytes: 0, personal: needsBatch ? twinEvidenceBatch() : undefined };
  }

  function automaticConflicts(auth: RequestAuth, threads: Set<string>, snapshot: LearningSnapshot, epoch: string) {
    const batch = snapshot.savedScan!;
    const facts = new Map<string, ReturnType<typeof summarizeTwinConflicts>>();
    const stamps = new Map<string, string>();
    for (const thread of threads) {
      const stamp = savedProofStamp(auth, thread, epoch);
      if (!stamp) { batch.status = "too_large"; return; }
      stamps.set(thread, stamp);
      const cached = conflictFacts.get(thread, stamp);
      if (cached) {
        if (batch.remainingAnchors < 1) { batch.status = "scanning"; return; }
        batch.remainingAnchors--;
        const unchanged = "deniedAtChange" in cached.anchor ? cached.anchor.deniedAtChange === evidenceChanges
          : deps.desktopProof!.provesFingerprints!(epoch, thread, [cached.anchor]);
        if (unchanged && stamp === savedProofStamp(auth, thread, epoch)) {
          facts.set(thread, cached.facts);
          continue;
        }
        conflictFacts.forget(thread);
      }
      const rows = learnedRows(auth, [thread], false, true, false, snapshot);
      if (batch.status) return;
      if (snapshot.exhausted || stamp !== savedProofStamp(auth, thread, epoch)) { batch.status = "scanning"; return; }
      const summary = summarizeTwinConflicts(thread, rows);
      const checked = snapshot.sources.get(thread);
      const anchor = checked?.path?.find(line => line.role === "user");
      const fingerprint = anchor && fingerprintDesktopTwinRows([anchor])?.[0];

      // The stamp covers the live receipt database and grant policy. The store
      // generation also catches in-memory edits before reusing an empty result.
      const anchorProof = fingerprint ?? (checked?.deniedReceipts || (checked?.owner && checked.path && !anchor)
        ? { deniedAtChange: evidenceChanges } : undefined);
      if (!anchorProof || !conflictFacts.put(thread, stamp, summary, anchorProof)) batch.unretainedSummary = true;
      facts.set(thread, summary);
    }
    return { facts, current: () => [...stamps].every(([thread, stamp]) => savedProofStamp(auth, thread, epoch) === stamp) };
  }

  let evidenceChanges = 0;
  function savedScope(auth: RequestAuth, saved: readonly ReviewedTwinSource[], snapshot: LearningSnapshot) {
    if (!desktop) return;
    const consent = privateStore.reviewContext();
    if (consent.twin?.paused) return null;
    const selection = learningSources(auth, consent.sourceIds, consent.allPersonal);
    if (selection.status) { if (snapshot.savedScan) snapshot.savedScan.status = selection.status; return null; }
    const selected = new Set(selection.sources), explicit = new Set(consent.sourceIds);
    if (!selected.size || new Set([...selected, ...saved.map(source => source.thread)]).size < 2) return;
    const receiptThreads = new Set([...selected].filter(thread => !explicit.has(thread) &&
      Boolean(savedProofStamp(auth, thread, consent.scopeEpoch))));
    const automatic = consent.allPersonal && consent.scopeEpoch && receiptThreads.size
      ? automaticConflicts(auth, receiptThreads, snapshot, consent.scopeEpoch) : undefined;
    if (snapshot.savedScan?.status) return null;
    const fresh = automatic ? [...selected].filter(thread => !automatic.facts.has(thread)) : selection.sources;
    const rows = learnedRows(auth, fresh, false, true, false, snapshot);
    if (snapshot.savedScan?.status || snapshot.savedScan?.redaction !== heldSecretPolicyRevision()) return null;
    return { selected, explicit, snapshot, rows, automatic };
  }

  function recheckSelectedConflicts(scope: ReturnType<typeof savedScope>, saved: readonly ReviewedTwinSource[], valid: Set<string>) {
    if (!scope || !valid.size) return valid;
    const { selected, rows } = scope;
    const approved = saved.filter(source => valid.has(source.digest));
    for (const thread of new Set(approved.map(source => source.thread).filter(thread => !selected.has(thread)))) {
      const path = store.savedSourcePath(thread, approved.filter(source => source.thread === thread).map(source => source.message), unresolvedIndirectTwinEvidence, scope.snapshot.savedScan?.raw);
      if (!path || !chargeEvidence(scope.snapshot, Buffer.byteLength(JSON.stringify(path)))) return new Set<string>();
      rows.push(...threadRows(thread, false, true, path));
    }
    if (scope.automatic) {
      const facts = new Map(scope.automatic.facts);
      for (const thread of new Set(rows.map(row => row.thread))) {
        facts.set(thread, summarizeTwinConflicts(thread, rows.filter(row => row.thread === thread)));
      }
      const conflicts = savedTwinConflicts(facts, approved);
      if (!conflicts) {
        if (scope.snapshot.savedScan) scope.snapshot.savedScan.status = "too_large";
        return new Set<string>();
      }
      for (const digest of conflicts) valid.delete(digest);
      return valid;
    }
    withholdConflictingLessons(rows, approved, valid);
    return valid;
  }

  function withholdConflictingLessons(rows: TwinLearningRow[], approved: readonly ReviewedTwinSource[], valid: Set<string>) {
    if (!approved.length) return;
    const reviewed = new Map<string, Set<string>>();
    for (const source of approved) {
      const id = source.thread + ":" + source.message;
      const keys = reviewed.get(id) ?? new Set<string>();
      for (const question of source.questions ?? []) keys.add(twinLessonKey(question));
      reviewed.set(id, keys);
    }
    const conflicts = new Set<string>();
    const view = twinLearningView([], [], rows, undefined, { keys: reviewed, conflicts });
    for (const source of approved) {
      if (view.incompleteSources?.length || conflicts.has(source.thread + ":" + source.message)) valid.delete(source.digest);
    }
  }

  function savedProofStamp(auth: RequestAuth, thread: string, epoch: string | undefined) {
    if (!epoch || !verifiedAutomaticLearning() || !deps.desktopProof?.personal() || !deps.mayLearn() ||
        !deps.ownerLine(undefined) || deps.requiresCompleteOwnerHistory?.() || privateStore.desktopProofEpoch() !== epoch) return;
    if (deps.desktopProof.sourceCurrent?.(thread) === false) return;
    const bot = store.botByThread(thread), task = bot && store.taskByThread(bot.id, thread);
    if (!bot || !task || task.botApi || task.outside || !eligible(deps.visible(auth), bot, task) || !deps.ownerThread(thread) ||
        !deps.desktopProof.ownsThread(epoch, bot.id, thread)) return;
    const policy = heldSecretPolicyRevision(), witness = deps.desktopProof.witness?.();
    if (policy === null || !witness || !deps.desktopProof.provesFingerprints || !deps.desktopProof.fileCurrent?.()) return;
    return JSON.stringify([epoch, witness, policy, deps.desktopProof.grantFingerprint?.(epoch)]);
  }

  function storeFor(auth: RequestAuth, releaseDetails: () => boolean, verifying?: (status: TwinLookupVerification, unavailable?: string[]) => void) {
    // Rechecking one anchor per selected history and at most two per lesson
    // must leave room for a full-sized history, even after a cache hit.
    const savedScan = Object.assign(twinEvidenceBatch(), {
      unsupported: new Set<string>(), remainingAnchors: MAX_TWIN_REQUEST_ANCHORS, remainingBytes: MAX_TWIN_REQUEST_BYTES, raw: { rows: 32_768, bytes: MAX_TWIN_REQUEST_BYTES }, unretainedSummary: false,
    });
    return createAiTwinStore(deps.dataDir, deps.workspace, (sources) => {
      // Each release check must consult live receipts again after asynchronous work.
      if (savedScan.remainingBytes <= 0 || savedScan.remainingAnchors <= 0) { verifying?.("scanning"); return new Set<string>(); }
      savedScan.unretainedSummary = false;
      const valid = new Set<string>();
      if (!transcriptCurrent()) { verifying?.("incomplete"); return valid; }
      const reportVerification = () => {
        if (!savedScan.status) return;
        const unavailable = sources.flatMap(source => source.lessonId && savedScan.unsupported.has(source.thread) ? [source.lessonId] : []);
        const cannotResume = savedScan.status === "scanning" && savedScan.unretainedSummary;
        verifying?.(savedScan.status === "too_large" || cannotResume ? "incomplete" : savedScan.status, unavailable);
      };
      const checkedStamps = new Map<string, { epoch: string; stamp: string }>();
      const pendingProofs: Array<{ source: ReviewedTwinSource; stamp: string; anchors: TwinReceiptFingerprint[] }> = [];
      const snapshot: LearningSnapshot = { sources: new Map(), bytes: 0, savedScan };
      const scope = savedScope(auth, sources, snapshot);
      if (scope === null) {
        reportVerification();
        return valid;
      }
      for (const thread of new Set(sources.map(source => source.thread))) {
        if (desktop && deps.desktopProof?.sourceCurrent?.(thread) === false) { savedScan.status = "too_large"; continue; }
        const checked = scope?.snapshot.sources.get(thread);
        const origins = sources.filter(source => source.thread === thread);
        const epoch = automaticDesktopEpoch(thread);
        if (epoch && deps.desktopProof?.fileCurrent?.() === false) { savedScan.status = "too_large"; continue; }
        const stamp = savedProofStamp(auth, thread, epoch);
        if (epoch && stamp) {
          checkedStamps.set(thread, { epoch, stamp });
          const anchors = origins.map(source => savedProofs.anchors(source, stamp));
          const rows = anchors.flatMap(value => value ?? []);
          if (anchors.every(Boolean) && rows.length <= savedScan.remainingAnchors) {
            savedScan.remainingAnchors -= rows.length;
            if (deps.desktopProof!.provesFingerprints!(epoch, thread, rows) && savedProofStamp(auth, thread, epoch) === stamp) {
              for (const source of origins) valid.add(source.digest);
              continue;
            }
            savedProofs.forget(thread);
          }
        }
        const index = sourceIndex(auth, [thread], true, snapshot);
        if (snapshot.exhausted) savedScan.status ??= "scanning";
        const path = snapshot.sources.get(thread)?.path;
        if (path?.some(indirectTwinMessage)) {
          const referenced = new Set(path.flatMap(line => line.replyToId ? [line.replyToId] : []));
          if (path.some(line => unresolvedIndirectTwinEvidence(line, referenced))) continue;
        }
        const recoverLimit = scope?.explicit.has(thread) && !scope.snapshot.exhausted && checked?.path === null &&
          scope.rows.some(row => row.thread === thread && row.message === "#limit" && row.incompleteEvidence);
        const verifyOriginal = desktop && !scope?.selected.has(thread);
        let recoveredPath: Message[] | null = null;
        let recovered: ReturnType<typeof twinSourceIndex> | undefined;
        const missing = origins.filter(source => !index(thread, source.message));
        if (missing.length && desktop && !automaticDesktopEpoch(thread) && mayLearn() && !deps.requiresCompleteOwnerHistory?.()) {
          const bot = store.botByThread(thread), task = bot && store.taskByThread(bot.id, thread);
          if (bot && task && eligible(deps.visible(auth), bot, task) && deps.ownerThread(thread)) {
            const approvedRows = new Set(origins.flatMap(source => source.parent ? [source.message, source.parent] : [source.message]));
            const targets = recoverLimit ? [...approvedRows] : missing.map(source => source.message);
            recoveredPath = store.savedSourcePath(thread, targets, (line, referenced) =>
              unresolvedIndirectTwinEvidence(line, referenced) || Boolean((verifyOriginal || recoverLimit) && line.role === "user" && !approvedRows.has(line.id)), savedScan.raw);
            if (recoveredPath && !chargeEvidence(snapshot, Buffer.byteLength(JSON.stringify(recoveredPath)))) { verifying?.("scanning"); return new Set<string>(); }
            if (recoveredPath) recovered = twinSourceIndex(twinSourceRows(threadRows(thread, false, false, recoveredPath, true)));
          }
        }
        const reusable = stamp && savedProofStamp(auth, thread, epoch) === stamp;
        for (const source of origins) {
          if ((index(thread, source.message) ?? recovered?.(thread, source.message))?.digest !== source.digest) continue;
          valid.add(source.digest);
          if (reusable && path) {
            const anchors = fingerprintDesktopTwinRows(path.filter(row => row.role === "user" && (row.id === source.message || row.id === source.parent)));
            if (anchors) pendingProofs.push({ source, stamp, anchors });
          }
        }
        if (recoverLimit && scope && recoveredPath) {
          scope.rows = scope.rows.filter(row => row.thread !== thread);
          scope.rows.push(...threadRows(thread, false, true, recoveredPath));
        }
        const evidence = path?.length ? path : recoveredPath;
        if (verifyOriginal && evidence) {
          const approved = origins.filter(source => valid.has(source.digest));
          if (approved.length) withholdConflictingLessons(threadRows(thread, false, true, evidence), approved, valid);
        }
      }
      for (const [thread, { epoch, stamp }] of checkedStamps) {
        if (savedProofStamp(auth, thread, epoch) !== stamp) {
          savedScan.status = "scanning";
          valid.clear();
          break;
        }
      }
      if (!transcriptCurrent() || (desktop && [...(scope?.selected ?? []), ...sources.map(source => source.thread)].some(thread => deps.desktopProof?.sourceCurrent?.(thread) === false))) {
        verifying?.("incomplete");
        return new Set<string>();
      }
      if (scope?.automatic && !scope.automatic.current()) { verifying?.("scanning"); return new Set<string>(); }
      if (scope?.rows.some(row => row.incompleteEvidence)) verifying?.("incomplete");
      const current = recheckSelectedConflicts(scope, sources, valid);
      reportVerification();
      for (const { source, stamp, anchors } of pendingProofs) {
        if (current.has(source.digest)) savedProofs.remember(source, stamp, anchors);
      }
      return current;
    }, refreshWatched, releaseDetails);
  }

  if (deps.enabled) store.onChange(change => {
    evidenceChanges++;
    if ("threadId" in change && change.threadId) { checkpoints.forget(change.threadId); longHistory.forget(change.threadId); desktopHistory.forget(change.threadId); savedProofs.forget(change.threadId); conflictFacts.forget(change.threadId); }
    else if (change.type === "bot" || change.type === "bot.deleted") { checkpoints.clear(); longHistory.clear(); desktopHistory.clear(); savedProofs.clear(); conflictFacts.clear(); }
    if (change.type === "bot" || change.type === "bot.deleted" || change.type === "bots.order" || change.type === "thread.deleted") discovery.reset();
    if (desktop && deps.desktopProof && change.type === "bot" && change.threadId) {
      const task = store.taskByThread(change.botId, change.threadId);
      if (!task || task.botApi || task.outside || task.openedBy || task.routineRunId || task.archivedAt) {
        deps.desktopProof.forgetThread(change.threadId);
        if (task?.outside || task?.botApi || task?.openedBy || task?.routineRunId) privateStore.discardConversation(change.threadId);
      }
    }
    if (change.type === "thread.deleted") return privateStore.discardConversation(change.threadId);
    if (change.type === "message.patch") {
      watched ??= new Set(privateStore.conversationSources().flatMap(source => [source.message, source.parent]
        .filter(Boolean).map(id => source.thread + ":" + id)));
      if (!watched.has(change.threadId + ":" + change.message.id)) return;
    } else if (change.type !== "thread.reset") return;
    privateStore.discardConversation(change.threadId, () => {
      const index = twinSourceIndex(twinSourceRows(threadRows(change.threadId, false, false, undefined, true)));
      return message => bindDesktopSource(index(change.threadId, message))?.digest;
    });
  });

  function learningSources(auth: RequestAuth, sources: readonly string[], allPersonal = false) {
    if (!verifiedAutomaticLearning() || !mayLearn()) {
      checkpoints.clear(); longHistory.clear(); desktopHistory.clear(); savedProofs.clear(); conflictFacts.clear();
      return { sources };
    }
    if (!allPersonal) return { sources };
    const desktopEpoch = desktop && deps.desktopProof ? privateStore.desktopProofEpoch() : undefined;
    const owns = desktop && deps.desktopProof ? (bot: string, thread: string) => Boolean(desktopEpoch && deps.desktopProof!.ownsThread(desktopEpoch, bot, thread)) : undefined;
    const phoneGrants = desktopEpoch && deps.desktopProof?.grantFingerprint?.(desktopEpoch);
    if (phoneGrants !== lastPhoneGrants) {
      discovery.reset();
      lastPhoneGrants = phoneGrants;
    }
    const page = discovery.advance(store.bots, owns);
    if (page.status) return { sources: [], status: page.status };
    const visible = deps.visible(auth);
    const automatic = page.entries.flatMap(({ botId, threadId }) => {
      const bot = store.bot(botId);
      const task = bot && store.taskByThread(botId, threadId);
      return bot && task && (!owns || owns(botId, threadId)) && !task.botApi && !task.outside && eligible(visible, bot, task) ? [{ bot, task }] : [];
    });
    const selected = new Set([...sources, ...automatic.map(({ task }) => task.threadId)]);
    checkpoints.retain(selected); longHistory.retain(selected);
    desktopHistory.retain(new Set(automatic.map(({ task }) => task.threadId)));
    return { sources: [...selected], automatic };
  }

  function learning(auth: RequestAuth, sources: readonly string[], target?: { thread: string; message: string; question?: string }, allPersonal = false) {
    const visible = deps.visible(auth);
    const rooms = store.groups.filter((group) => visible.group(group.id) && deps.roomReady(group))
      .map((group) => ({ id: group.id, label: group.name }));
    if (!transcriptCurrent()) return { conversations: [], rooms, examples: [], personalDiscovery: "source_changed" as const };
    const selection = learningSources(auth, sources, allPersonal);
    if (selection.status) return { conversations: [], rooms, examples: [], personalDiscovery: selection.status };
    const conversations = selection.automatic && !(desktop && deps.desktopProof) ? selection.automatic.map(({ bot, task }) => ({
      id: task.threadId, label: [bot.name, task.title].filter(Boolean).join(" · "),
    })) : mayLearn() ? store.bots.flatMap((bot) => store.tasks(bot.id)
      .filter((task) => eligible(visible, bot, task))
      .map((task) => ({ id: task.threadId, label: [bot.name, task.title].filter(Boolean).join(" · ") }))) : [];
    const snapshot = learningSnapshot(selection.automatic, sources);
    sources = selection.sources;
    const selectedDesktopSources = desktop && deps.desktopProof ? new Set(privateStore.reviewContext().sourceIds) : undefined;
    const rows = learnedRows(auth, sources, false, true, false, snapshot);
    const view = twinLearningView(conversations, rooms, rows, target);
    const proofSources = target ? [] : [...new Set(view.examples.map(example => example.thread))];
    const index = twinSourceIndex(twinSourceRows(learnedRows(auth, proofSources, false, true, true, snapshot)));
    const style = target || (allPersonal && view.incompleteSources?.length) ? undefined : learnedStyle(auth, sources, snapshot, allPersonal);
    if (snapshot.changedTranscript || !transcriptCurrent()) return { conversations, rooms, examples: [], personalDiscovery: "source_changed" as const };
    if (snapshot.personal && snapshot.personal.redaction !== heldSecretPolicyRevision()) snapshot.personal.status = "scanning";
    if (snapshot.personal?.status) return { conversations, rooms, examples: [], personalDiscovery: snapshot.personal.status };
    return { ...view, style, examples: view.examples.map(example => ({ ...example, ...(selectedDesktopSources?.has(example.thread) ? { needsOwnerConfirmation: true as const } : {}), digest: bindDesktopSource(index(example.thread, example.message))?.digest })) };
  }

  function roomAnswer(auth: RequestAuth, group: GroupRecord, threadId: string, text: string) {
    const question = /^(?:@AI ?Twin(?:[,:：]\s*|\s+)|\/twin\s+)(\S[\s\S]*)$/i.exec(text)?.[1];
    if (!question || !deps.enabled || deps.blocked() || !deps.roomReady(group) ||
        (!desktopOwner(auth) && !phone(auth) && !signedIn(auth)) || deps.roomSendRefused(auth, threadId)) return;
    const visible = deps.visible(auth);
    if (!visible.group(group.id) || !visible.thread(threadId)) return;
    try {
      const status = kenRoomStatus(store, group.id, threadId);
      if (!status) return;
      // Status can invalidate a queued reply, but cannot grant or rewrite a lesson.
      const match = privateStore.roomReply(group.id, question);
      if (match) return { ...match, checkpoint: createHash("sha256").update(status.revision).digest("hex") };
    }
    catch { return; }
  }

  function publish(
    threadId: string,
    request: Pick<Message, "text" | "replyToId" | "sendId" | "sender" | "queueId">,
    answer: string,
  ): Message {
    const at = Date.now();
    const messages = store.appendLinkedMessages(threadId, [
      { sourceId: "request", message: { ...request, at, role: "user", kind: "text", channelMode: "chat" } },
      { sourceId: "reply", replySourceId: "request", message: {
        at, role: "bot", kind: "text", text: redactSecretsInText(answer),
        from: { botId: "ai-twin", name: "AI Twin", color: "#64748b" },
      } },
    ]);
    return messages.get("request")!;
  }

  function queueActor(auth: RequestAuth): QueuedTwinReply["actor"] {
    if (auth.kind === "session") return { kind: "session", id: auth.session.id };
    if (auth.companionDevice) return { kind: "companion", device: auth.companionDevice, boot };
    return { kind: "desktop" };
  }

  function liveActor(actor: QueuedTwinReply["actor"]): RequestAuth | null {
    if (actor.kind === "session") {
      const session = deps.sessionRecord(actor.id);
      return session && { kind: "session", session, via: "bearer", scopes: session.scopes };
    }
    if (!desktop) return null;
    if (actor.kind === "desktop") return { kind: "loopback", scopes: ["admin", "client"], desktopOwner: true };
    // The sidecar verifies pairing at admission. After a reboot the prior device authorization can no longer be proven.
    if (actor.boot !== boot || revokedDevices.has(actor.device)) return null;
    return { kind: "loopback", scopes: ["admin", "client"], companionDevice: actor.device };
  }

  const reply: NonNullable<ChannelRouteDeps["twinReply"]> = ({ auth, group, threadId, text, replyTo, sendId }, working) => {
    const match = roomAnswer(auth, group, threadId, text);
    if (!match) return;
    if (working) return { pending: { twinId: match.twinId, revision: match.revision, checkpoint: match.checkpoint, actor: queueActor(auth) } };
    return { message: publish(threadId, { text, replyToId: replyTo?.id, sendId, sender: deps.sender(auth) }, match.answer) };
  };

  return {
    reply,
    sharedAnswer(group: GroupRecord, threadId: string, id?: string) {
      if (!deps.enabled || deps.blocked() || !deps.roomReady(group) || group.dm ||
          (group.threadId !== threadId && !store.groupTaskByThread(group.id, threadId))) return;
      try {
        const path = store.activePath(threadId);
        const row = path.findLast(m => (!id || m.id === id) && m.role === "bot" && m.kind === "text" && m.from?.botId === "ai-twin");
        if (!row?.text || !row.replyToId || row.text.length > 4000) return;
        const prompt = path.find(m => m.id === row.replyToId && m.role === "user" && m.kind === "text");
        const question = /^(?:@AI ?Twin(?:[,:：]\s*|\s+)|\/twin\s+)(\S[\s\S]*)$/i.exec(prompt?.text ?? "")?.[1];
        if (!question) return;
        const status = kenRoomStatus(store, group.id, threadId);
        if (!status) return;
        const match = privateStore.roomReply(group.id, question);
        if (match && match.answer === row.text && redactSecretsInText(row.text) === row.text) return row;
      } catch { return; }
    },
    routineIdentity: () => deps.enabled && desktop && !deps.blocked() ? privateStore.reviewContext().twin : null,
    drain(group: GroupRecord, threadId: string, item: ChannelQueueItem) {
      const pending = item.twinReply;
      if (!pending) return "cancelled" as const;
      const auth = liveActor(pending.actor);
      const match = auth && roomAnswer(auth, group, threadId, item.text);
      if (!match || match.twinId !== pending.twinId || match.revision !== pending.revision || match.checkpoint !== pending.checkpoint) return "cancelled" as const;
      publish(threadId, {
        text: item.text, replyToId: item.replyToId, sendId: item.sendId, sender: item.sender, queueId: item.id,
      }, match.answer);
    },
    desktopProofEpoch(thread?: string) {
      if (!deps.enabled || !desktop || !verifiedAutomaticLearning() || !mayLearn()) return;
      if (thread) {
        const bot = store.botByThread(thread), task = bot && store.taskByThread(bot.id, thread);
        if (!task || task.archivedAt || task.botApi || task.outside || task.openedBy || task.routineRunId || store.groupByThread(thread)) return;
      }
      return privateStore.desktopProofEpoch();
    },
    clearPersonalEvidence() { checkpoints.clear(); longHistory.clear(); desktopHistory.clear(); savedProofs.clear(); conflictFacts.clear(); },
    revokeDevice(device: string) { revokedDevices.add(device); checkpoints.clear(); longHistory.clear(); desktopHistory.clear(); savedProofs.clear(); conflictFacts.clear(); },
    routes: createAiTwinRoutes({
      routineAssignments:deps.routineAssignments, review: deps.review, store: privateStore, storeFor, assertUnattended: deps.assertUnattended,
      desktopForwardOnly: Boolean(desktop && deps.desktopProof),
      verifiedAutomaticLearning,
      source: (auth, thread, message): TwinExampleSource | undefined => sourceIndex(auth, [thread], true)(thread, message),
      preview: deps.preview, zaloRecipe: deps.zaloRecipe, owner, phone, canEnablePhone: desktop, desktop, learning,
      learnedStyle: (auth, sources, allPersonal) => {
        if (!transcriptCurrent()) return undefined;
        const selection = learningSources(auth, sources, allPersonal);
        if (selection.status) return undefined;
        const snapshot = learningSnapshot(selection.automatic, sources);
        const style = learnedStyle(auth, selection.sources, snapshot, allPersonal);
        return snapshot.personal && (snapshot.personal.status || snapshot.personal.redaction !== heldSecretPolicyRevision()) ? undefined : style;
      },
      blocked: deps.blocked,
    }),
  };
}
