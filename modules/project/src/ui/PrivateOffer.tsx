import { Show } from "solid-js";
import { explainLocked, hasPremiumPlan, offerSubscription } from "@app/license.ts";
import { openExternal } from "@app/desktop.ts";
import { inCapacitor } from "@app/viewer/mode.ts";
import { privateNote, subscriptionReason, type PrivateRefusalCode } from "./private-allowance.ts";
import { loadAllowance, privateAllowance, privateOffer, setPrivateOffer } from "./store.ts";
import { tt } from "./texts.ts";

/**
 * Private online projects (Premium, 5 without a subscription; private-allowance.ts): the note next to the « Private »
 * choice and the offer shown after a refusal of the server. Local folders, NAS and git repositories stay free.
 */

/** Page of the offers on the site (subscription beyond the 5 private projects of Premium). */
const OFFERS_URL = "https://cadycam.com/#tarifs";

/**
 * Opens the offer: Premium (account module, same window as the other Premium features); beyond the private projects of
 * Premium, the subscription offered in the application (`offerSubscription`, account module), the allowance read again
 * once subscribed so that the user can retry at once; otherwise the offers of the site (never from the mobile
 * application: no purchase page there).
 */
export function openPrivateOffer(code: PrivateRefusalCode | null = privateOffer()): void {
  if (code !== "private_limit" && !hasPremiumPlan()) return void explainLocked("premium");
  const site = () => {
    if (!inCapacitor()) openExternal(OFFERS_URL);
  };
  if (code !== "private_limit") return site();
  const reason = subscriptionReason(privateAllowance(), tt("priv.subscriptionReason"));
  const then = () =>
    void loadAllowance().then((a) => {
      if (a?.canPrivate) setPrivateOffer(null);
    });
  void offerSubscription({ reason, then }).then((shown) => {
    if (!shown) site();
  });
}

/** « Premium » badge (free account) or « n / 5 private » (Premium) next to the « Private » choice. */
export function PrivateNote() {
  const note = () => privateNote(privateAllowance());
  return (
    <Show when={note()}>
      {(n) => {
        const v = n();
        return v.kind === "premium" ? (
          <span class="prj-chip prj-premium" title={tt("priv.premiumTitle")} data-testid="prj-private-premium">
            {tt("priv.premiumBadge")}
          </span>
        ) : (
          <span class="prj-chip" title={tt("priv.countTitle")} data-testid="prj-private-count">
            {tt("priv.count").replace("{used}", String(v.used)).replace("{limit}", String(v.limit))}
          </span>
        );
      }}
    </Show>
  );
}

/** After a refusal (or a click on « Private » without the right): why, and a button to the offer. */
export function PrivateOfferNote() {
  return (
    <Show when={privateOffer()}>
      {(code) => (
        <p class="prj-hint warn" data-testid="prj-private-offer">
          {code() === "private_limit" ? tt("priv.limitReached").replace("{limit}", String(privateAllowance()?.privateLimit ?? 5)) : tt("priv.premiumRequired")}{" "}
          <button class="btn primary" onClick={() => openPrivateOffer(code())}>
            {tt(code() === "private_limit" ? "priv.seeSubscription" : "priv.seePremium")}
          </button>{" "}
          <button class="link-btn" onClick={() => setPrivateOffer(null)}>
            {tt("priv.dismiss")}
          </button>
        </p>
      )}
    </Show>
  );
}
