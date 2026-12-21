// Modified for StartupBot.
/** New in Team mode (src/components/whats-new/TeamNewsPopup.tsx): once per person on a Team Cloud, after What's new. */
export type TeamNewsSlide = "ownApps" | "departments" | "officeNetwork";

/** Everyone's slides, and for the team's Owner and Admins the one about what only they set up. */
export function teamNewsSlides(admin: boolean): TeamNewsSlide[] {
  return ["ownApps", "departments", ...(admin ? ["officeNetwork" as const] : [])];
}
