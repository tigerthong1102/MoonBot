export const BROWSER_PREPARATION_FAILED = "Could not safely prepare saved browser logins. Close this browser and try again.";

export class BrowserPreparationError extends Error {
  constructor() {
    super(BROWSER_PREPARATION_FAILED);
  }
}
