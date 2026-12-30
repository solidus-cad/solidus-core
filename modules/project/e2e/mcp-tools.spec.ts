import { readFileSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * The project_* AI tools (what an MCP client or the AI tab calls), run through the `aiTools` registry by two accounts
 * against a real server (COLLAB_TOKENS, as collab-online.spec.ts; skipped without it). No dialog may wait for a click:
 * every call answers within a few seconds, a refusal with `code` and `next`.
 *
 * Alice: create → add → publish → share + invite. Bob: join → reserve refused → fork → change → propose → review
 * refused. Alice: sync → requests → accept. Bob: sync (main up to date), publish on main; Alice publishes her outdated
 * tab: stale, then kept as a proposal. Tasks (create, 50 %), discussion (page, poll, vote).
 */

const tokensFile = process.env.COLLAB_TOKENS;

type Result = { error: boolean; body: Record<string, unknown>; ms: number };

async function user(browser: Browser, name: string, url: string, token: string, errors: string[]): Promise<Page> {
  const page = await (await browser.newContext({ locale: "fr-FR", viewport: { width: 1440, height: 900 } })).newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
    const w = window as unknown as Record<string, unknown>;
    const granted = (h: FileSystemHandle) => Object.assign(h, { queryPermission: async () => "granted", requestPermission: async () => "granted" });
    w.showDirectoryPicker = async () => granted(await navigator.storage.getDirectory());
    w.showSaveFilePicker = async (o: { suggestedName?: string }) => (await navigator.storage.getDirectory()).getFileHandle(o.suggestedName ?? "doc", { create: true });
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await page.evaluate(
    async ({ name, url, token }) => {
      const root = await navigator.storage.getDirectory();
      for await (const n of (root as unknown as { keys(): AsyncIterable<string> }).keys()) await root.removeEntry(n, { recursive: true });
      await (await import("/src/profile.ts")).setUserName(name);
      (await import("/src/host.ts")).setLibraryAccess({ url, accessToken: () => token });
    },
    { name, url, token },
  );
  return page;
}

/** Calls a tool of the registry, as the MCP bridge does; fails after 10 s (a dialog waiting for a click). */
async function tool(page: Page, name: string, args: Record<string, unknown> = {}): Promise<Result> {
  return page.evaluate(
    async ({ name, args }) => {
      const H = await import("/src/host.ts");
      const t = H.contributions("aiTools").find((x) => x.id === name);
      if (!t) return { error: true, body: { code: "missing-tool" }, ms: 0 };
      const t0 = performance.now();
      const r = await Promise.race([t.run(args), new Promise<null>((res) => setTimeout(() => res(null), 10_000))]);
      if (!r) return { error: true, body: { code: "timeout" }, ms: 10_000 };
      const raw = (r.content[0] as { text: string }).text;
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        body = { raw };
      }
      return { error: !!r.isError, body, ms: performance.now() - t0 };
    },
    { name, args },
  );
}

/** Changes the radius of the active part (modelling is not the subject: the store of the application). */
const setRadius = (page: Page, r: string) =>
  page.evaluate(async (r) => {
    const S = await import("/src/store.ts");
    S.commit((d) => {
      (d.features[0]!.params as Record<string, string>).radius = r;
    });
  }, r);

test("AI tools of the project: open, add, publish, share, join, fork, propose, review, sync, stale, tasks, discussion", async ({ browser }) => {
  test.skip(!tokensFile, "COLLAB_TOKENS: file of the collaborative e2e server");
  const { url, tokens } = JSON.parse(readFileSync(tokensFile!, "utf8")) as { url: string; tokens: { alice: string; bob: string } };
  const errors: string[] = [];
  const alice = await user(browser, "Alice", url, tokens.alice, errors);
  const bob = await user(browser, "Bob", url, tokens.bob, errors);

  // No project: refusals with a code and what to call next.
  const none = await tool(alice, "project_status");
  expect(none.body).toMatchObject({ code: "no-project" });
  expect(String(none.body.next)).toContain("project_open");

  // Alice: a flange (saved), a new project, the flange added and published, shared online, Bob invited.
  await alice.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    const D = await import("/src/docfiles/documents.ts");
    S.commit((d) => {
      d.name = "Bride";
      d.features = [{ id: "f1", type: "cylinder", name: "Bride", params: { op: "add", x: "0", y: "0", z: "0", radius: "30", height: "10", axis: "z" } }];
      d.rollback = 1;
    });
    if (!(await D.saveDoc(W.ws.activeId))) throw new Error("not saved");
  });
  const created = await tool(alice, "project_open", { create: "Robot" });
  expect(created.error, JSON.stringify(created.body)).toBe(false);
  expect((await tool(alice, "project_add_document", { document: "Bride" })).body).toMatchObject({ added: { name: "Bride" } });
  expect((await tool(alice, "project_publish_version", { document: "Bride", message: "v1" })).body).toMatchObject({ published: { message: "v1" } });
  expect((await tool(alice, "project_publish_version", { document: "Bride", message: "again" })).body).toMatchObject({ code: "nothing-new" });
  expect((await tool(alice, "project_reserve", { document: "Bride", message: "Alice s'en occupe" })).error).toBe(false);
  const shared = await tool(alice, "project_share", { invite: ["bob@collab.test"] });
  expect(shared.body).toMatchObject({ online: true, storage: "online", invited: ["bob@collab.test"] });
  // Reservations are kept by the server project: taken again online.
  await tool(alice, "project_reserve", { document: "Bride", message: "Alice s'en occupe" });

  // Bob: the invitation listed, accepted by project name.
  expect((await tool(bob, "project_join")).body).toMatchObject({ code: "choose", invitations: [{ project: "Robot" }] });
  const joined = await tool(bob, "project_join", { invitation: "Robot" });
  expect(joined.body).toMatchObject({ joined: "Robot", user: "Bob", documents: ["Bride"] });
  // The flange is Alice's: refused, with the fork as the way out.
  const taken = await tool(bob, "project_reserve", { document: "Bride", message: "moi" });
  expect(taken.body).toMatchObject({ code: "reserved" });
  expect(String(taken.body.next)).toContain("project_fork");
  // Personal copy, changed, proposed; he cannot accept it himself.
  const fork = await tool(bob, "project_fork", { document: "Bride", message: "rayon" });
  expect(fork.body).toMatchObject({ document: "Bride", opened: true });
  const copy = String(fork.body.copy);
  expect(copy).toMatch(/^fork\/bob\//);
  expect((await tool(bob, "project_propose", { message: "same" })).body).toMatchObject({ code: "nothing-to-propose" });
  await setRadius(bob, "36");
  const proposed = await tool(bob, "project_propose", { message: "Rayon 36 pour le roulement" });
  expect(proposed.body).toMatchObject({ proposed: { branch: copy, state: "pending", author: "Bob" } });
  const notAllowed = await tool(bob, "project_review", { document: "Bride", decision: "accept" });
  expect(notAllowed.body).toMatchObject({ code: "not-allowed", managers: ["Alice"] });

  // Alice: sync, the request listed, accepted; main has it.
  expect((await tool(alice, "project_sync")).body).toMatchObject({ synced: true, pendingRequests: 1 });
  expect((await tool(alice, "project_requests")).body).toMatchObject({ canDecide: true, requests: [{ branch: copy, message: "Rayon 36 pour le roulement" }] });
  const accepted = await tool(alice, "project_review", { document: "Bride", decision: "accept" });
  expect(accepted.body).toMatchObject({ accepted: { branch: copy } });
  expect((await tool(alice, "project_requests", { state: "accepted" })).body).toMatchObject({ requests: [{ branch: copy, state: "accepted", decidedBy: "Alice" }] });

  // Bob: sync, main up to date; he opens main and publishes on it (Alice released the flange).
  expect((await tool(alice, "project_reserve", { document: "Bride", release: true })).error).toBe(false);
  expect((await tool(bob, "project_sync")).body).toMatchObject({ synced: true });
  expect((await tool(bob, "project_open", { document: "Bride", branch: "zzz" })).body).toMatchObject({ code: "unknown-branch" });
  expect((await tool(bob, "project_open", { document: "Bride" })).body).toMatchObject({ opened: true, branch: "main" });
  const bobMain = await bob.evaluate(async () => {
    const S = await import("/src/store.ts");
    return (S.state.doc.features[0]!.params as Record<string, string>).radius;
  });
  expect(bobMain).toBe("36");
  await setRadius(bob, "38");
  expect((await tool(bob, "project_publish_version", { message: "Rayon 38" })).body).toMatchObject({ published: { author: "Bob" } });

  // Alice changes her outdated tab: refused at once (no dialog), then kept as a proposal.
  await tool(alice, "project_open", { document: "Bride" });
  await setRadius(alice, "40");
  const stale = await tool(alice, "project_publish_version", { message: "Rayon 40" });
  expect(stale.body).toMatchObject({ code: "stale", head: { message: "Rayon 38" } });
  expect(stale.ms).toBeLessThan(8_000);
  const kept = await tool(alice, "project_publish_version", { message: "Rayon 40", on_stale: "propose" });
  expect(kept.body).toMatchObject({ stale: true, handled: "propose" });
  expect(((await tool(alice, "project_requests")).body.requests as { author: string }[]).some((r) => r.author === "Alice")).toBe(true);

  // Tasks: Alice creates one on the flange, Bob sets it to 50 % and comments it.
  const task = await tool(alice, "project_tasks", { action: "create", title: "Perçages", document: "Bride" });
  const taskId = String((task.body.created as { id: string }).id);
  await tool(bob, "project_sync");
  expect((await tool(bob, "project_tasks", { action: "update", task: taskId, progress: 50, status: "doing" })).body).toMatchObject({ updated: { progress: 50, status: "doing" } });
  expect((await tool(bob, "project_tasks", { action: "comment", task: taskId, text: "Trois trous M6" })).body).toMatchObject({ commented: taskId });
  expect((await tool(bob, "project_tasks", { action: "update", task: "nope", progress: 5 })).body).toMatchObject({ code: "unknown-task" });

  // Discussion: Alice writes a page with a poll, Bob votes, Alice reads the count.
  const pageText = "# Matière\n\n```poll\nid: matiere\nquestion: Quelle matière ?\noptions:\n- Alu\n- Acier\n```\n";
  const page = await tool(alice, "project_discussion", { action: "create", title: "Matière", text: pageText });
  expect(page.body).toMatchObject({ created: { title: "Matière", polls: [{ id: "matiere" }] } });
  await tool(bob, "project_sync");
  expect((await tool(bob, "project_discussion", { action: "vote", page: "Matière", poll: "matiere", choices: ["Bois"] })).body).toMatchObject({ code: "bad-format" });
  expect((await tool(bob, "project_discussion", { action: "vote", page: "Matière", poll: "matiere", choices: ["Alu"] })).body).toMatchObject({ voted: ["Alu"] });
  await tool(alice, "project_sync");
  expect((await tool(alice, "project_discussion", { action: "read", page: "Matière" })).body).toMatchObject({ polls: [{ counts: { Alu: 1, Acier: 0 }, voters: 1 }] });
  // A poll made by the tool (anonymous: counts without names), Bob votes, Bob cannot close it, Alice does.
  const made = await tool(alice, "project_discussion", { action: "poll", question: "Couleur ?", options: ["Rouge", "Bleu"], anonymous: true, closes: "2099-01-31" });
  expect(made.body).toMatchObject({ created: { question: "Couleur ?", options: ["Rouge", "Bleu"], anonymous: true, closes: "2099-01-31T23:59:59.999Z" }, page: { title: "Sondages" } });
  const pollId = (made.body as { created: { id: string } }).created.id;
  await tool(bob, "project_sync");
  expect((await tool(bob, "project_discussion", { action: "vote", page: "Sondages", poll: pollId, choices: ["Bleu"] })).body).toMatchObject({ voted: ["Bleu"] });
  expect((await tool(bob, "project_discussion", { action: "close", page: "Sondages", poll: pollId })).body).toMatchObject({ code: "forbidden" });
  await tool(alice, "project_sync");
  const closed = await tool(alice, "project_discussion", { action: "close", page: "Sondages", poll: pollId });
  expect(closed.body).toMatchObject({ closed: { closed: true, counts: { Rouge: 0, Bleu: 1 }, voters: 1 } });
  expect((closed.body as { closed: Record<string, unknown> }).closed.votes).toBeUndefined();
  expect((await tool(alice, "project_tasks", { action: "list" })).body).toMatchObject({ tasks: [{ id: taskId, progress: 50 }] });

  expect(errors).toEqual([]);
});
