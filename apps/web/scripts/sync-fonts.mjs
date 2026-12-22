// Copies the caption fonts (and their licences) from packages/templates/fonts to public/fonts, which the browser
// loads them from. The copy is git-ignored: packages/templates/fonts is the one place the files live.
// Runs before `next dev` and `next build`, so `pnpm build` and the Cloudflare build both get it.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const from = join(here, "../../../packages/templates/fonts");
const to = join(here, "../public/fonts");

if (!existsSync(from)) { console.error(`sync-fonts: ${from} is missing`); process.exit(1); }
const files = readdirSync(from).filter((f) => f.endsWith(".woff2") || f.endsWith("-OFL.txt"));
if (!files.some((f) => f.endsWith(".woff2"))) { console.error("sync-fonts: no .woff2 files found"); process.exit(1); }
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
for (const f of files) cpSync(join(from, f), join(to, f));
console.log(`sync-fonts: ${files.length} files -> public/fonts`);
