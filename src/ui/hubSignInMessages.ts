import { t } from "../i18n";
import type { SignInResult } from "../io/rcamhub";

/**
 * What to tell someone whose rcamhub sign-in did not complete.
 *
 * One sentence per way it can end, shared by every place that offers a sign-in
 * button (the Save dialog, the start screen) so the same failure is never worded
 * two ways. Each says what happened and, where there is one, what to do.
 *
 * "blocked" has no fallback link on purpose: signing in on the hub's own tab
 * would sign them in THERE and give this app no token, so the only route is the
 * popup, and the message says how to let it through.
 */
export function signInFailureMessage(result: Extract<SignInResult, { ok: false }>): string {
  switch (result.reason) {
    case "unregistered-origin":
      return t("hub.signInUnavailableHere", { host: location.host });
    case "blocked":
      return t("hub.popupsBlocked");
    case "cancelled":
      return t("hub.signInCancelled");
    case "denied":
      return t("hub.signInDenied");
    case "error":
      return result.message;
    default:
      return t("hub.signInTimeout");
  }
}
