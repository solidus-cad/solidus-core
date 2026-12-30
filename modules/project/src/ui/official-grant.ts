import { createSignal } from "solid-js";
import { addLicenseGrant } from "@app/license.ts";
import { tt } from "./texts.ts";

/**
 * Premium tools offered in the official projects of the team (lot 10): while the active document belongs to an
 * official public project, every paid feature is granted (license.ts, `addLicenseGrant`), whatever the account's plan.
 *
 * Where « official » comes from: only the server. The flag is read from its answers for the connected online project
 * (GET /projects/:id and every write: `official`) and kept for the session, by project id. A local project
 * (`.cadycam/project.json`) is never official, whatever its file says; a fork is a project of its own on the server
 * (`official` false); a working copy (branch, « My working copy ») stays in the project, so it is granted.
 *
 * Out of the project nothing changes: the document must be one of the project (its file in the project folder, known
 * to the project as a document, one of its branches or a version copy). A document saved elsewhere (Save as, copy of
 * the file) leaves the project and loses the grant.
 */

/** What the decision needs, gathered by `installOfficialGrant` from the store (pure: tests). */
export interface OfficialGrantInput {
  /** Kind of the connected project backend ("server" for an online project, "local", null: none). */
  backendKind: string | null;
  /** Id and visibility of the connected online project, as the server gave them (null: none). */
  online: { id: string; visibility: string } | null;
  /** Server verdicts of this session: project id → official. */
  verified: Readonly<Record<string, boolean>>;
  /** Is the active document a document of the connected project (main, branch or version copy)? */
  inProject: boolean;
}

/** Are the Premium tools offered for the active document? */
export function officialGrantDecision(i: OfficialGrantInput): boolean {
  if (i.backendKind !== "server" || !i.online || !i.inProject) return false;
  return i.verified[i.online.id] === true && i.online.visibility === "public";
}

const [verified, setVerified] = createSignal<Record<string, boolean>>({});

/**
 * Notes the server's word on a project (an answer that carries `official`); answers without it (no change, partial
 * pages) leave the verdict of the session as it was.
 */
export function noteOfficial(id: string, official: unknown): void {
  if (typeof official !== "boolean") return;
  if (verified()[id] === official) return;
  setVerified((v) => ({ ...v, [id]: official }));
}

/** Is the project known (from the server) as official in this session? */
export const isOfficial = (id: string | null | undefined): boolean => !!id && verified()[id] === true;

/** Session verdicts (tests). */
export const officialVerdicts = (): Readonly<Record<string, boolean>> => verified();
/** Forgets the verdicts (tests). */
export const resetOfficialVerdicts = (): void => void setVerified({});

/**
 * Plugs the grant into the license of the application. `read` gathers the state of the store (reactive); kept as a
 * parameter so that this file does not depend on the store (and the store not on the license).
 */
export function installOfficialGrant(read: () => Omit<OfficialGrantInput, "verified">): () => void {
  return addLicenseGrant({
    id: "project.official",
    active: () => officialGrantDecision({ ...read(), verified: verified() }),
    note: () => tt("grant.note"),
  });
}
