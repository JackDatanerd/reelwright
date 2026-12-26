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
  /** Other languages the speaker may use. Used to flag unexpected detection. */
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
}

export interface Transcriber {
  transcribe(req: TranscribeRequest): Promise<TranscriptResult>;
}

export type TranscriberErrorCode = "http" | "network" | "bad_response";

export class TranscriberError extends Error {
  readonly code: TranscriberErrorCode;
  readonly status: number | undefined;
  constructor(code: TranscriberErrorCode, message: string, status?: number) {
    super(message);
    this.name = "TranscriberError";
    this.code = code;
    this.status = status;
  }
}
