// Compare scribe_v3 with other transcribers against your own Audacity labels (SESSIONS.md 1, SPEC 11 test 1).
//
//   1. Put each clip beside its label export, in a folder named for its languages (main first):
//        clips/en/intro.wav     clips/en/intro.txt
//        clips/sw+en/shop.m4a   clips/sw+en/shop.txt
//      In Audacity give every word its own label, then File > Export > Export Labels.
//   2. Put ELEVENLABS_API_KEY and at least two of DEEPGRAM_API_KEY, ASSEMBLYAI_API_KEY, OPENAI_API_KEY in .env.
//   3. pnpm --filter @reelwright/core timing
//
// The report is printed and saved to out/timing/report.md. Replies are saved too, so running again costs nothing for
// clips that have not changed (--fresh asks again). Other options: --clips <dir>, --out <dir>, --lang <code> for
// files put straight in clips/, --only scribe,deepgram. clips/ and out/ are git-ignored: these are real people.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PROVIDERS } from "./timing/providers";
import { runTimingTest } from "./timing/run";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

async function main() {
  const argv = process.argv.slice(2).filter((a) => a !== "--");
  const opts = { clips: resolve(root, "clips"), out: resolve(root, "out/timing"), lang: undefined as string | undefined, only: undefined as string[] | undefined, fresh: false };
  const from = process.env.INIT_CWD ?? process.cwd();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--clips") opts.clips = resolve(from, next());
    else if (a === "--out") opts.out = resolve(from, next());
    else if (a === "--lang") opts.lang = next();
    else if (a === "--only") opts.only = next().split(",");
    else if (a === "--fresh") opts.fresh = true;
    else throw new Error(`unknown option ${a}`);
  }
  const unknown = opts.only?.filter((id) => !PROVIDERS.some((p) => p.id === id)) ?? [];
  if (unknown.length) throw new Error(`unknown service ${unknown.join(", ")} (known: ${PROVIDERS.map((p) => p.id).join(", ")})`);
  const wanted = PROVIDERS.filter((p) => (opts.only ? opts.only.includes(p.id) : process.env[p.keyName]));
  const missing = wanted.filter((p) => !process.env[p.keyName]).map((p) => p.keyName);
  if (missing.length) throw new Error(`not set in .env: ${missing.join(", ")}`);
  if (!opts.only && (!wanted.some((p) => p.id === "scribe") || wanted.length < 3)) {
    throw new Error("set ELEVENLABS_API_KEY and at least two of DEEPGRAM_API_KEY, ASSEMBLYAI_API_KEY, OPENAI_API_KEY in .env (or name the services with --only)");
  }
  const { report } = await runTimingTest({
    clipsDir: opts.clips, outDir: opts.out, providers: wanted, keys: process.env, fresh: opts.fresh,
    ...(opts.lang ? { lang: opts.lang } : {}), log: (line) => console.log(line),
  });
  console.log(`\n${report}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
