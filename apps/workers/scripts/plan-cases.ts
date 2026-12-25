// Session 25: 20 sample commands on an invented script, with the operations each should become.
// Used by test/command.test.ts (mocked model) and scripts/plan-eval.ts (real providers).
import { addSfx, addTranscript, applyCommands, buildTokens, checkOperations, emptyProject, setMusicTrack, type Command, type Project } from "@reelwright/core";
import { TEMPLATES } from "@reelwright/templates";

/** Words 300 ms long, 40 ms apart; "|" is a 900 ms pause. */
function take(project: Project, assetId: string, script: string): Project {
  let t = 0;
  const words: Array<{ text: string; startMs: number; endMs: number }> = [];
  for (const text of script.split(" ")) {
    if (text === "|") { t += 900; continue; }
    words.push({ text, startMs: t, endMs: t + 300 });
    t += 340;
  }
  return addTranscript(project, assetId, buildTokens({ assetId, words })).project;
}

export function sampleProject(): Project {
  let p = emptyProject();
  p = take(p, "take1", "Um, here is the biggest mistake new creators make.");
  p = take(p, "take2", "They wait, uh, | for perfect gear. It costs 500 dollars.");
  p = take(p, "take3", "You know, your phone is already enough.");
  p = take(p, "take4", "So stop waiting and post today. Follow for more.");
  p = setMusicTrack(p, "music1");
  return addSfx(p, { builtin: "whoosh" }, [{ on: "start" }]).project;
}

export const SAMPLE_COMMANDS: ReadonlyArray<{ command: string; expected: Command[] }> = [
  { command: "cut all the ums and uhs", expected: [{ op: "remove_fillers" }] },
  { command: "tighten up the long pauses", expected: [{ op: "shorten_pauses" }] },
  { command: "take out the “you know” in the third line", expected: [{ op: "cut_words", line: 3, text: "You know," }] },
  { command: "delete the last line", expected: [{ op: "delete_line", line: 4 }] },
  { command: "move the third line to the top", expected: [{ op: "move_line", line: 3, to: 1 }] },
  { command: "open with the sentence about what it costs", expected: [{ op: "start_with", line: 2, text: "It costs 500 dollars." }] },
  { command: "label the first line Hook", expected: [{ op: "label_line", line: 1, label: "Hook" }] },
  { command: "switch to the boxed word captions", expected: [{ op: "set_style", template: "boxed-word" }] },
  { command: "make the captions all caps", expected: [{ op: "set_style", case: "upper" }] },
  { command: "highlight the word mistake", expected: [{ op: "mark_keywords", line: 1, text: "mistake" }] },
  { command: "zoom in on line two", expected: [{ op: "set_effect", effect: "punch", on: true, line: 2 }] },
  { command: "play the whole video at 1.25x", expected: [{ op: "set_speed", from: 125 }] },
  { command: "ramp the last line from normal speed up to one and a half times", expected: [{ op: "set_speed", from: 100, to: 150, line: 4 }] },
  { command: "put a riser on the cut after the first line", expected: [{ op: "add_sound", sound: "riser", at: "after_line", line: 1 }] },
  { command: "get rid of the sound effects", expected: [{ op: "remove_sounds" }] },
  { command: "set the music to -24 dB", expected: [{ op: "set_music", gainDb: -24 }] },
  { command: "reduce the background noise", expected: [{ op: "set_audio", denoise: true }] },
  { command: "drop the music and cut the fillers", expected: [{ op: "remove_music" }, { op: "remove_fillers" }] },
  { command: "export this and post it to TikTok", expected: [] },
  { command: "translate the captions into French", expected: [] },
];

const content = (p: Project): string => { const { version: _v, ...rest } = p; return JSON.stringify(rest); };

/** Right = every operation is valid and, applied, gives the same project as the expected ones. A request that must be refused needs none. */
export function matches(got: readonly Command[], expected: readonly Command[], p: Project = sampleProject()): boolean {
  if (!expected.length || !got.length) return expected.length === got.length;
  if (!checkOperations({ operations: got }, p, TEMPLATES).ok) return false;
  return content(applyCommands(p, got).project) === content(applyCommands(p, expected).project);
}
