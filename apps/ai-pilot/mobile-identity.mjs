export const MOBILE_ASSISTANT = "Ken";
export const MOBILE_TITLE = "CEO";

export function mobileBotName(title) {
  return title === "StartupBot" ? MOBILE_ASSISTANT : title;
}
