import type { OnlineModeration } from "./server-backend.ts";
import { tt } from "./texts.ts";

/** Words of the moderation (lot 11) without any store: the ban of the account, what is hidden. */

type Ban = NonNullable<OnlineModeration["banned"]>;

/** « You are banned from this project (until …). Reason: … », or the suspension from every public project. */
export function banText(b: Ban): string {
  const head = tt(b.suspended ? "mod.suspendedErr" : "mod.bannedErr");
  const until = b.until ? ` ${tt("mod.until").replace("{date}", b.until.slice(0, 10))}` : "";
  return `${head}${until}.${b.reason ? ` ${tt("mod.reasonIs").replace("{reason}", b.reason)}` : ""}`;
}

/** Comment hidden by the moderation: by itself, or by the ban of its author with « hide contents ». */
export const commentIsHidden = (m: OnlineModeration | undefined, c: { id: string; author: string; hidden?: boolean }): boolean =>
  !!c.hidden || !!m?.hidden.comments.includes(c.id) || !!m?.hidden.authors.includes(c.author);

/** Page hidden by the moderation (a wiki page only by itself: many write it). */
export const pageIsHidden = (m: OnlineModeration | undefined, p: { id: string; author: string; doc?: string }): boolean =>
  !!m?.hidden.pages.includes(p.id) || (!p.doc && !!m?.hidden.authors.includes(p.author));

/** Days of a ban from the choice of the dialog ("" = for good). */
export const banDays = (v: string): number | null => {
  const n = Number(v);
  return v && Number.isInteger(n) && n > 0 ? n : null;
};
