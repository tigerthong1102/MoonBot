import { sessionRequestScopes, type RequestAuth } from "../request-auth.ts";
import type { SessionRecord } from "../sessions.ts";
import type { ReviewMessage, ReviewSkill } from "../skill-review.ts";
import { listSkills, readSkillFile } from "../skills.ts";

interface ReviewAccess {
  team: boolean;
  session(id: string): SessionRecord | null;
  visible(auth: RequestAuth, threadId: string): boolean;
  level(auth: RequestAuth, botId: string): string;
  threadRefusal(auth: RequestAuth, threadId: string): string | null;
}

export function createSkillReviewAccess(deps: ReviewAccess) {
  function mayReview(id: string, botId: string, threadId: string): boolean {
    const session = deps.session(id);
    if (!session || session.token || !session.scopes.some(scope => scope === "client" || scope === "admin")) return false;
    const scopes = sessionRequestScopes(session);
    const auth: RequestAuth = { kind: "session", via: "bearer", session: { ...session, scopes }, scopes };
    return deps.visible(auth, threadId) && ["chat", "edit"].includes(deps.level(auth, botId))
      && !deps.threadRefusal(auth, threadId);
  }
  function mayReviewSkills(auth: RequestAuth, botId: string, threadId: string): boolean {
    return auth.kind === "session" ? mayReview(auth.session.id, botId, threadId) : !deps.team && auth.trust !== "service";
  }
  return { requireSession: deps.team, mayReview, mayReviewSkills };
}

export function botReviewSkills(botId: string): ReviewSkill[] {
  return listSkills(botId).map(skill => ({
    name: skill.name,
    description: skill.description,
    editable: skill.editable,
    enabled: skill.enabled,
    sha256: skill.sha256,
    ...(skill.editable ? { body: readSkillFile(botId, skill.name) } : {}),
  }));
}

export function reviewTranscriptFor(
  owned: { group?: unknown } | null | undefined, excluded: () => boolean, messages: () => readonly ReviewMessage[],
) {
  return owned && !excluded() ? { messages: messages(), room: Boolean(owned.group) } : null;
}
