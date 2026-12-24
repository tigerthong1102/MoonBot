export const generatedReviewWindowMs = 5 * 60_000;
export const generatedRoomLimit = 8;

export function generatedMandateInput(question, context, turn) {
  const fields = [question, context.map(entry => [entry.seq, entry.text])];
  if (turn) {
    fields.push([turn.number, turn.limit, turn.topicLength, turn.previous]);
    if (turn.host === true) fields.push("discussion-host");
  }
  return JSON.stringify(fields);
}

function mandateFields(mandate) {
  return [mandate.name, mandate.instructions, mandate.context, mandate.approval];
}

export function generatedGrantMessage({ origin, owner, pairing, id, twin, revision, rooms, expires, provider, dailyLimit }) {
  if (provider.mandate) return JSON.stringify([
    "startupbot.inbox.generated-release", 7, origin, owner, pairing, id, twin, revision, rooms, expires,
    provider.key, provider.name, provider.model, provider.destination, 5, "group-mandate", ...mandateFields(provider.mandate),
  ]);
  if (provider.delegatedGroup === true) return JSON.stringify([
    "startupbot.inbox.generated-release", 6, origin, owner, pairing, id, twin, revision, rooms, expires,
    provider.key, provider.name, provider.model, provider.destination, 5, "delegated-group-mention",
  ]);
  if (provider.release) return JSON.stringify(["startupbot.inbox.generated-release", 5, origin, owner, pairing, id, twin, revision, rooms, expires,
    provider.key, provider.name, provider.model, provider.destination, provider.release, provider.recipient, provider.lesson?.question, provider.lesson?.answer, provider.lesson?.format, "one-approved-lesson"]);
  if (dailyLimit !== undefined) {
    return JSON.stringify(["startupbot.inbox.generated-release", 3, origin, owner, pairing, id, twin, revision, rooms, expires,
      provider.key, provider.name, provider.model, provider.destination, "while-online", 5, 600000, dailyLimit, 86400000, "current-message-only"]);
  }
  return JSON.stringify([
    "startupbot.inbox.generated-release", generatedRoomKinds(rooms).length ? 2 : 1, origin, owner, pairing, id, twin, revision, rooms, expires,
    provider.key, provider.name, provider.model, provider.destination, 5, "current-message-only",
  ]);
}

export function generatedPostMessage({ origin, owner, pairing, id, source, room, nonce, expires, inputHash, answer, rooms, kind, dailyLimit, release, recipient, reviewed, delegatedGroup, mandate }) {
  if (mandate) return JSON.stringify([
    "startupbot.inbox.generated-post", 7, origin, owner, pairing, id, source, room, nonce, expires, inputHash, answer,
    ...mandateFields(mandate), reviewed === true,
  ]);
  if (delegatedGroup === true) return JSON.stringify([
    "startupbot.inbox.generated-post", 6, origin, owner, pairing, id, source, room, nonce, expires, inputHash, answer,
  ]);
  if (reviewed === true) return JSON.stringify(["startupbot.inbox.reviewed-post", 1, origin, owner, pairing, id, source, room, kind ?? null, recipient ?? null, release ?? null, nonce, expires, inputHash, answer]);
  if (release) return JSON.stringify(["startupbot.inbox.generated-post", 4, origin, owner, pairing, id, source, room, recipient, release, nonce, expires, inputHash, answer]);
  if (dailyLimit !== undefined) {
    return JSON.stringify(["startupbot.inbox.generated-post", 3, origin, owner, pairing, id, source, room, kind, nonce, expires, inputHash, answer]);
  }
  if (generatedRoomKinds(rooms).length) {
    return JSON.stringify(["startupbot.inbox.generated-post", 2, origin, owner, pairing, id, source, room, kind, nonce, expires, inputHash, answer]);
  }
  return JSON.stringify(["startupbot.inbox.generated-post", 1, origin, owner, pairing, id, source, room, nonce, expires, inputHash, answer]);
}

export function generatedRoomKinds(rooms) {
  if (!Array.isArray(rooms) || !rooms.length || rooms.length > 2 || new Set(rooms).size !== rooms.length ||
      !rooms.every(ref => ref === "all-direct" || ref === "all-managed-groups")) return [];
  return rooms.map(ref => ref === "all-direct" ? "direct" : "group");
}


export function generatedRenewalMessage({origin,owner,pairing,id,nonce,expires}) {
  return JSON.stringify(["startupbot.inbox.generated-lease", 1, origin, owner, pairing, id, nonce, expires]);
}
