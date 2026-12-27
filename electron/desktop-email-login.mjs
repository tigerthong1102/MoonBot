import { accountIssuer, inAppSignIn } from "./account-sign-in.mjs";
import { cleanEmail } from "./cloud-signin.mjs";
import { validDeviceGrant } from "./control-plane-client.mjs";

// Use the issuer's delegated grant, like the native apps. Neither the grant
// secret nor the partition cookie ever crosses the renderer bridge.
export function desktopEmailLogin(origin, { begin, exchange }) {
  if (origin !== accountIssuer) return undefined;
  let current, busy = false;
  function cancel() {
    current?.controller.abort();
    current?.login.clear();
    current = undefined;
  }
  return async (input, { check, language, http = fetch }) => {
    const { attempt, action } = input ?? {};
    if (typeof attempt !== "string" || !/^[a-f0-9-]{36}$/.test(attempt)) return "invalid";
    if (action === "cancel") {
      if (current?.attempt === attempt) cancel();
      return "cancelled";
    }
    if (busy) return "signInLimited";
    busy = true;
    try {
      if (action === "email" || action === "password") {
        const email = cleanEmail(input.email);
        if (!email) return "invalid";
        if (action === "email" && current?.attempt === attempt && current.email === email)
          return await current.login.resend();
        cancel();
        const controller = new AbortController();
        const login = inAppSignIn({ http, check, language, signal: controller.signal });
        current = { attempt, controller, login, email };
        const step = await login.start(email, action, async () => {
          const grant = await begin(email, controller.signal);
          if (!validDeviceGrant(grant)) throw Error(grant === "limited" ? "signInLimited" : "verification");
          return grant;
        });
        if (controller.signal.aborted) return "cancelled";
        return step.uncertain ? "uncertain" : step.step;
      }
      const flow = current;
      if (action !== "confirm" || flow?.attempt !== attempt) return "deviceExpired";
      const grant = await flow.login.confirm({ value: input.value, factor: input.factor });
      if (current !== flow) return "cancelled";
      if (!grant) return "factor";
      const poll = () => exchange(flow.email, grant.code, flow.controller.signal);
      let result = await poll();
      if (result === "pending" && !grant.approved && current === flow) {
        // Match the native grace period for a delayed issuer commit. Never replay credentials.
        await new Promise(resolve => setTimeout(resolve, 600));
        if (current !== flow) return "cancelled";
        result = await poll();
      }
      // A completed exchange must still notify account observers after dismissal.
      if (result === "ok" && current !== flow) return "ok";
      if (result === "pending" && !grant.approved && current === flow) {
        grant.poll = false;
        grant.factor = false;
        return "reenter";
      }
      if (current !== flow) return "cancelled";
      if (result === "ok" || result === "invalid") cancel();
      if (result === "ok") return "ok";
      // An uncertain response is retried by reading/polling, never by resending a password.
      return result === "invalid" ? "deviceExpired" : "pending";
    } catch (error) {
      const reason = error?.message;
      return ["credentials","code","deviceExpired","signInLimited","invalid"].includes(reason) ? reason : "verification";
    } finally {
      busy = false;
    }
  };
}
