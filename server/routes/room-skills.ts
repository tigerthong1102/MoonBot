import { z } from "zod";
import { isSkillName } from "../../shared/skill-md.ts";
import { readSkillLibraryIndex, libraryContentMatches, skillsLibraryRoot } from "../skill-library.ts";
import type { GroupRecord, Store } from "../store.ts";

const link = z.strictObject({
  name: z.string().refine(isSkillName),
  importedAt: z.string().min(1).max(64),
});
const request = z.discriminatedUnion("action", [
  link.extend({ action: z.literal("share") }),
  link.extend({ action: z.literal("forward"), from: z.string().regex(/^[\w-]{1,128}$/) }),
  link.extend({ action: z.literal("remove") }),
]);

export function changeRoomSkill(
  store: Pick<Store, "group" | "patchGroup">, visible: (thread: string) => boolean, id: string, input: unknown,
): {status: number; error: string} | {sharedSkills: NonNullable<GroupRecord["sharedSkills"]>} {
  const parsed = request.safeParse(input);
  if (!parsed.success) return { status: 400, error: "invalid skill reference" };
  const data = parsed.data;
  const { name, importedAt } = data;
  const room = (id: string) => {
    const group = store.group(id);
    return group && !group.dm && visible(group.threadId) ? group : undefined;
  };
  const linked = (group: GroupRecord) => group.sharedSkills?.some(s => s.name === name && s.importedAt === importedAt);
  const target = room(id);
  if (!target) return { status: 404, error: "no such room" };
  if (data.action === "forward") {
    const source = room(data.from);
    if (!source || source.id === id || !linked(source)) return { status: 404, error: "shared skill unavailable" };
  }
  const refs = target.sharedSkills ?? [];
  let sharedSkills;
  if (data.action === "remove") {
    sharedSkills = refs.filter(ref => ref.name !== name || ref.importedAt !== importedAt);
    if (refs.length === sharedSkills.length) return { sharedSkills };
  } else {
    const entry = readSkillLibraryIndex()[name];
    if (!entry || entry.reviewState !== "approved" || entry.importedAt !== importedAt || !libraryContentMatches(skillsLibraryRoot(), entry))
      return { status: 409, error: "skill unavailable" };
    if (linked(target)) return { sharedSkills: refs };
    sharedSkills = [...refs.filter(ref => ref.name !== name), { name, importedAt }];
    if (sharedSkills.length > 200) return { status: 422, error: "too many shared skills" };
  }
  if (!store.patchGroup(id, { sharedSkills })) return { status: 404, error: "no such room" };
  return { sharedSkills };
}

export function canAssignRoomSkill(
  group: GroupRecord | undefined, botId: string, name: string, importedAt: string,
): boolean {
  if (!group || group.dm || !group.memberIds.includes(botId) ||
    !group.sharedSkills?.some(ref => ref.name === name && ref.importedAt === importedAt)) return false;
  const entry = readSkillLibraryIndex()[name];
  return !!entry && entry.importedAt === importedAt && entry.reviewState === "approved" && libraryContentMatches(skillsLibraryRoot(), entry);
}
