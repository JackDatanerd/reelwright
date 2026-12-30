"use client";
// Session 25: the command bar's calls to the Worker, and the words for what can go wrong.
import { COMMAND_LIMITS, checkOperations, type Command, type Project } from "@reelwright/core";
import { TEMPLATES } from "@reelwright/templates";
import { ApiError, api, send } from "./api";
import { COMMON_TEXT } from "./common-errors";

export const VOICE_MAX_MS = 15_000;
/** A model, or a recording going up over a slow connection, may take longer than an ordinary request. */
const MODEL_TIMEOUT_MS = 120_000;
export const COMMAND_MAX_CHARS = COMMAND_LIMITS.maxCommandChars;

export const COMMAND_TEXT: Record<string, string> = {
  command_not_configured: "The command bar is not set up yet.",
  command_limit: "You have used today's commands. Try again tomorrow.",
  no_script: "There is no script to edit yet.",
  script_too_long: "This script is too long for the command bar.",
  document_changed: "The project changed while asking. Send it again.",
  bad_plan: "The reply was not a list of allowed changes, so nothing was done. Try saying it another way.",
  planner_unavailable: "The model did not answer. Try again in a moment.",
  voice_unavailable: "The recording could not be turned into text. Try again or type it.",
  voice_too_long: "That recording is too long.",
  voice_quota: "The transcription account is out of credit. Type the command instead.",
  planner_timeout: "The model took too long. It may still be charged for, so try once more and then wait.",
  planner_auth: "The command bar is not set up correctly (the model's key was refused, or its account is out of credit or at its spending limit).",
  planner_lost: "The model's answer was lost on the way. It may still be charged for, so try once more and then wait.",
  planner_setup: "The model provider rejected the request, so the command bar may be set up wrongly. Nothing was changed.",
  plan_cut_off: "The model's answer was cut off, so nothing was done. Ask for fewer changes at once.",
  plan_refused: "The model refused that request, so nothing was done.",
};
export const commandError = (e: unknown): string => (e instanceof ApiError && (COMMAND_TEXT[e.code] || COMMON_TEXT[e.code])) || "Something went wrong. Try again.";

/** The Worker has checked the operations; they are checked again here against the project on screen. */
export async function requestPlan(projectId: string, command: string, version: number, project: Project): Promise<Command[]> {
  const r = await api<{ operations: unknown }>(`/api/projects/${projectId}/command`, { method: "POST", body: { command, expectedVersion: version }, timeoutMs: MODEL_TIMEOUT_MS });
  const checked = checkOperations({ operations: r.operations }, project, TEMPLATES);
  if (!checked.ok) throw new ApiError(422, "bad_plan");
  return checked.operations;
}

export async function sendVoice(projectId: string, audio: Blob): Promise<string> {
  const r = await send<{ text?: string }>(`/api/projects/${projectId}/command/voice`, { method: "POST", contentType: audio.type, body: audio, timeoutMs: MODEL_TIMEOUT_MS });
  return r.text ?? "";
}

export interface Recording { stop: () => void; cancel: () => void }

/** Records from the microphone until stop(), or for 15 seconds. */
export async function record(done: (audio: Blob) => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const release = () => stream.getTracks().forEach((t) => t.stop());
  try {
    const mimeType = ["audio/webm", "audio/mp4", "audio/ogg"].find((m) => MediaRecorder.isTypeSupported(m));
    const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
    const chunks: Blob[] = [];
    let keep = true;
    const stop = () => { if (recorder.state !== "inactive") recorder.stop(); };
    const timer = setTimeout(stop, VOICE_MAX_MS);
    recorder.ondataavailable = (e) => { chunks.push(e.data); };
    recorder.onstop = () => { clearTimeout(timer); release(); if (keep) done(new Blob(chunks, { type: recorder.mimeType })); };
    recorder.start();
    return { stop, cancel: () => { keep = false; stop(); } };
  } catch (e) { release(); throw e; }
}
