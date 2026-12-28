// The characters a project's burned-in text needs that the bundled fonts do not have (see templates/missing.ts).
import { endCardSpec, type Caption, type Project } from "@reelwright/core";
import { displayWords, isFontFamilyId, missingLetters, type Template } from "@reelwright/templates";

export function projectMissingLetters(project: Project, captions: readonly Caption[], template: Template): string[] {
  const shown = captions.flatMap((c) => displayWords(c.words.map((w) => w.text), template.text));
  const card = endCardSpec(project.brand);
  const onCard = card ? missingLetters(card.lines, isFontFamilyId(card.font) ? card.font : "inter") : [];
  return [...new Set([...missingLetters(shown, template.font.family), ...onCard])];
}
