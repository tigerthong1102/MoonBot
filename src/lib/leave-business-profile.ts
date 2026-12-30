export function leaveBusinessProfile(root: ParentNode | null, proceed: () => void) {
  const editor = root?.querySelector("[data-profile-editor]");
  if (!editor) return proceed();
  const request = new CustomEvent("startupbot:leave-profile", { cancelable: true, detail: proceed });
  if (editor.dispatchEvent(request)) proceed();
}
