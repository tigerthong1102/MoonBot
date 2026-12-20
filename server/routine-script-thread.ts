// Modified for StartupBot.
// Script tools must run outside user conversations. A private script thread has no person to answer an approval
// request.
const PREFIX = "routine-script-";

export const scriptThreadId = (routineId: string): string => `${PREFIX}${routineId}`;

export const isScriptThread = (threadId: string): boolean => threadId.startsWith(PREFIX);

/** What a script is told when a call would wait on the person's answer in a chat. */
export const SCRIPT_CANNOT_ASK = "A routine's script runs with nobody watching, so it cannot send this: sending needs the person's OK in a chat. Return { send: { prompt } } to wake the bot, and the bot sends it in its run.";
