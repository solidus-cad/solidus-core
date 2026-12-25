// Identifier of the cad-core build the application is compiled with: a hash of the sources of the engine (core/,
// without its tests) and of what pins OCCT (tools/env.sh, tools/occt). Kept in the meshes written into the files
// (src/docfiles/meshCache.ts): a mesh computed by another engine is recomputed. Any change to these sources
// recomputes the meshes once, even one that does not change the shapes: it is only a cache.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

function files(dir, out) {
  if (!existsSync(dir)) return out;
  if (statSync(dir).isFile()) return out.push(dir), out;
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== "tests" && name !== "build" && !name.startsWith(".")) files(path, out);
    } else if (/\.(cpp|hpp|h|txt|sh|cmake)$/.test(name)) out.push(path);
  }
  return out;
}

/** 16 hexadecimal digits; "dev" when the sources are not there (application built outside the repository). */
export function coreBuildId() {
  const list = [join(ROOT, "core"), join(ROOT, "tools/env.sh"), join(ROOT, "tools/occt")].flatMap((d) => files(d, []));
  if (!list.length) return "dev";
  const h = createHash("sha256");
  for (const f of list) {
    // Line endings do not change the engine (Windows checkouts).
    h.update(relative(ROOT, f).replaceAll("\\", "/")).update("\0").update(readFileSync(f, "utf8").replaceAll("\r\n", "\n")).update("\0");
  }
  return h.digest("hex").slice(0, 16);
}
