import type { InputWord } from "./tokens";

export interface AudioInput {
  data: Uint8Array;
  filename: string;
  mimeType: string;
}

export interface TranscribeRequest {
  audio: AudioInput;
  /** Main language, e.g. "en" or "sw". Omit to let the provider detect it. */
  mainLanguage?: string;
  /** Other languages the speaker may use. Sent to the provider, and used to flag an unexpected detection. */
  secondaryLanguages?: string[];
  /** Give up sooner than the provider adapter's default. */
  timeoutMs?: number;
}

export interface AudioEvent {
  text: string;
  startMs: number;
  endMs: number;
}

export interface TranscriptResult {
  provider: string;
  model: string;
  /** Language the provider reported, as given by the provider. */
  language: string | null;
  words: InputWord[];
  /** Laughter, applause and so on. Kept out of the word list. */
  audioEvents: AudioEvent[];
  /** Things worth a human look, e.g. an unexpected language. */
  warnings: string[];
  /** The provider's response exactly as received (SPEC 9: stored unchanged). */
  raw: unknown;
  /** The same response as the text that arrived, for storing byte for byte. Absent for an answer read back from storage. */
  rawText?: string;
}

export interface Transcriber {
  transcribe(req: TranscribeRequest): Promise<TranscriptResult>;
}

/** "timeout": the request was sent and no answer came in time, so the provider may still bill it. */
export type TranscriberErrorCode = "http" | "network" | "timeout" | "bad_response";

/**
 * A connection that breaks this long after a request was sent may have broken after the work was done: it is treated
 * as possibly billed, and never sent again by itself. Sooner than this, the request is taken not to have arrived.
 */
export const LATE_FAILURE_MS = 10_000;

export class TranscriberError extends Error {
  readonly code: TranscriberErrorCode;
  readonly status: number | undefined;
  /** "quota": the account is out of credit, whatever HTTP status said so. */
  readonly reason: "quota" | undefined;
  /** For "bad_response": what came back, when any of it did. Never logged. */
  body?: string;
  constructor(code: TranscriberErrorCode, message: string, status?: number, reason?: "quota") {
    super(message);
    this.reason = reason;
    this.name = "TranscriberError";
    this.code = code;
    this.status = status;
  }
}
