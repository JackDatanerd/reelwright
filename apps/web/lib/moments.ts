"use client";
// Moment finding: the Worker's calls and the words for what can go wrong.
import type { Moment, MomentLength } from "@reelwright/core";
import { ApiError, api } from "./api";
import { COMMON_TEXT } from "./common-errors";

/** A long recording is read in one go: the Worker gives the model two and a half minutes. */
const SEARCH_TIMEOUT_MS = 170_000;

export interface MomentSearch { assetId: string; length: MomentLength; items: Moment[]; saved?: boolean }

export const MOMENT_TEXT: Record<string, string> = {
  moments_not_configured: "Finding moments needs the language model to be set up (the same settings as the command bar).",
  moments_limit: "You have used today's searches. Try again tomorrow.",
  no_script: "There is no saved script for this video yet. Transcribe it, wait for the project to save, then try again.",
  script_too_long: "This transcript is too long to search in one go.",
  bad_moments: "The model's answer could not be read. Try again.",
  moments_cut_off: "The model's answer was cut off. Try again, or ask for something narrower.",
  moments_refused: "The model would not answer for this transcript.",
  planner_timeout: "The model took too long. It may still be charged for, so try once more and then wait.",
  planner_lost: "The model's answer was lost on the way. It may still be charged for, so try once more and then wait.",
  planner_unavailable: "The model did not answer. Try again in a moment.",
  planner_auth: "The model's key was refused, or its account is out of credit or at its spending limit.",
  planner_setup: "The model provider rejected the request, so it may be set up wrongly.",
};
export const momentError = (e: unknown): string => (e instanceof ApiError && (MOMENT_TEXT[e.code] || COMMON_TEXT[e.code])) || "Something went wrong. Try again.";

export const findMoments = (projectId: string, assetId: string, length: MomentLength, focus: string): Promise<MomentSearch> =>
  api<MomentSearch>(`/api/projects/${projectId}/moments`, { method: "POST", body: { assetId, length, ...(focus.trim() ? { focus: focus.trim() } : {}) }, timeoutMs: SEARCH_TIMEOUT_MS });

export const savedMoments = async (projectId: string): Promise<MomentSearch[]> => (await api<{ searches: MomentSearch[] }>(`/api/projects/${projectId}/moments`)).searches;
