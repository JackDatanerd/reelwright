import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(join(import.meta.dirname, p), "utf8");

describe("container image dependencies", () => {
  const image = JSON.parse(read("../image-deps/package.json")) as { dependencies: Record<string, string> };
  const lock = JSON.parse(read("../image-deps/package-lock.json")) as { packages: Record<string, { version?: string }> };
  const pnpm = read("../../../pnpm-lock.yaml");
  const build = (JSON.parse(read("../package.json")) as { scripts: { build: string } }).scripts.build;

  it("installs exactly what the bundle leaves out", () => {
    expect([...build.matchAll(/--external:(\S+)/g)].map((m) => m[1]).sort()).toEqual(Object.keys(image.dependencies).sort());
  });
  it.each(Object.entries(image.dependencies))("pins %s to the tested version", (name, version) => {
    expect(lock.packages[`node_modules/${name}`]?.version).toBe(version);
    expect(pnpm).toMatch(new RegExp(`^  '?${name}@${version.replaceAll(".", "\\.")}'?:`, "m"));
  });
});
