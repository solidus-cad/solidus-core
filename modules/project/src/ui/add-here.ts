import { createSignal } from "solid-js";
import { setDocName } from "@app/store.ts";
import { closeDocumentNow, commitAsm, insertAssembly, insertPart, newAssembly, newPart, renameAssembly, ws } from "@app/workspace.ts";
import { saveDoc } from "@app/docfiles/documents.ts";
import { documentOf, type GraphDocNode } from "../engine/index.ts";
import { addDocument, currentUser, docStatus, online, openProjectDoc, project, setMessage } from "./store.ts";
import { bannedInfo } from "./moderation.ts";
import { addHereDenial, cleanDocName, type AddHereDenial } from "./view-logic.ts";
import { openProjectView } from "./view-state.ts";
import { tt, type ProjectKey } from "./texts.ts";

/**
 * Adding under an assembly of the Architecture view (lot B): a new part or sub-assembly created in the project (same
 * path as « Add to project »: saved in the project folder, added to the project), or an existing project document,
 * placed as an occurrence at the origin of the target assembly, which is saved. The Project view comes back on the
 * architecture afterwards. Refused, with the reason, to whoever may not change the project or that assembly.
 */

const [adding, setAdding] = createSignal(false);
export { adding };

/** Why nothing can be added under the assembly `docId`, null when it can. */
export function denialOf(node: GraphDocNode): AddHereDenial | null {
  const st = docStatus(node.docId);
  const by = st.state === "reserved" ? (st.info?.reservation.by ?? null) : null;
  return addHereDenial({
    banned: !!bannedInfo(),
    notMember: !!online() && !online()!.me,
    reservedBy: by && by !== currentUser() ? by : null,
    unreadable: !!node.unreadable,
  });
}

/** Text of a denial, for the tooltip of the disabled entries and the message of a refused add. */
export function denialText(node: GraphDocNode, d: AddHereDenial): string {
  const by = docStatus(node.docId).info?.reservation.by ?? "";
  return tt(`add.denied.${d}` as ProjectKey).replace("{name}", node.name).replace("{user}", by);
}

export type AddWhat = { kind: "part" | "assembly"; name: string } | { existing: string };

/** Adds under the assembly `target`; true when the occurrence is placed and the assembly saved. */
export async function addHere(target: GraphDocNode, what: AddWhat): Promise<boolean> {
  if (adding()) return false;
  const p = project();
  if (!p || !documentOf(p, target.docId)) return false;
  const denied = denialOf(target);
  if (denied) return (setMessage(denialText(target, denied)), false);
  setAdding(true);
  try {
    // The document to place: created and added to the project, or an existing one opened.
    let childId: string | null;
    let childKind: "part" | "assembly";
    let childName: string;
    if ("existing" in what) {
      const d = documentOf(p, what.existing);
      if (!d || (d.kind !== "part" && d.kind !== "assembly")) return false;
      childId = await openProjectDoc(d.id);
      childKind = d.kind;
      childName = d.name;
      if (!childId) return false;
    } else {
      childName = cleanDocName(what.name);
      if (!childName) return (setMessage(tt("add.noName")), false);
      childKind = what.kind;
      if (childKind === "part") {
        newPart();
        setDocName(childName);
      } else {
        newAssembly();
        renameAssembly(childName);
      }
      childId = ws.activeId;
      if (!(await addDocument(childId, { noPicker: true }))) {
        closeDocumentNow(childId);
        return false;
      }
    }
    // The target assembly: opened, the occurrence placed at its origin, saved.
    const asm = await openProjectDoc(target.docId);
    if (!asm || !ws.asm || ws.activeId !== asm) return (setMessage(tt("add.openFailed").replace("{name}", target.name)), false);
    const before = ws.asm.components.length;
    if (childKind === "part") insertPart(childId);
    else insertAssembly(childId);
    if (ws.asm.components.length === before) return false; // refused (loop…): the reason is already shown
    commitAsm((a) => {
      const c = a.components[a.components.length - 1]!;
      c.matrix = c.matrix.map((v, i) => (i >= 12 && i < 15 ? 0 : v));
    });
    if (!(await saveDoc(asm))) return false;
    setMessage(tt("add.done").replace("{child}", childName).replace("{name}", target.name));
    return true;
  } finally {
    setAdding(false);
    openProjectView("architecture");
  }
}
