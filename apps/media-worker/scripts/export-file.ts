// Run the real exporter on local files: tsx scripts/export-file.ts <plan.json> <source video> <out.mp4>
// Every asset in the plan is read from the one source file, unless named as `assetId=file` after <out.mp4> (Session 21). Used by the browser check of Session 17
// (apps/web/e2e/ratios.spec.ts), which compares what Chromium shows with what this renders.
import { copyFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { planAssetIds, type ExportPlan } from "@reelwright/core";
import { assetPrefix, exportPrefix, keys } from "@reelwright/media";
import { readFileSync } from "node:fs";
import { exportVideo } from "../src/export";
import type { Storage } from "../src/storage";

const [planFile, source, out, ...named] = process.argv.slice(2) as [string, string, string, ...string[]];
const files = new Map(named.map((n) => n.split("=") as [string, string]));
const fonts = resolve(import.meta.dirname, "../../../packages/templates/fonts");
const plan = JSON.parse(readFileSync(planFile, "utf8")) as ExportPlan;
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const prefix = exportPrefix(id(1), id(2), id(3));
const planKey = keys.exportPlan(prefix);
const inputs = planAssetIds(plan).map((assetId, i) => ({ assetId, key: `${assetPrefix(id(1), id(2), `00000000-0000-4000-8000-${String(100 + i).padStart(12, "0")}`)}original.mp4` }));
const storage: Storage = {
  download: (key, dest) => copyFile(key === planKey ? planFile : files.get(inputs.find((i) => i.key === key)!.assetId) ?? source, dest),
  upload: (_key, src, type) => (type === "video/mp4" ? copyFile(src, out) : Promise.resolve()),
  uploadBytes: (_key, bytes, type) => (type === "video/mp4" ? writeFile(out, bytes) : Promise.resolve()),
};
const result = await exportVideo({ exportId: id(3), prefix, planKey, inputs }, storage, { fontDir: fonts, log: (m) => console.error(m) });
if (!result.ok) { console.error(`export failed: ${result.error}`); process.exit(1); }
