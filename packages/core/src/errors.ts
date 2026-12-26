export type CoreErrorCode =
  | "invalid_project"
  | "unknown_clip"
  | "unknown_token"
  | "bad_range"
  | "bad_index"
  | "not_a_word"
  | "bad_text"
  | "too_many_clips"
  | "bad_timing"
  | "no_room"
  | "duplicate_id"
  | "bad_option"
  | "bad_style";

export class CoreError extends Error {
  readonly code: CoreErrorCode;
  constructor(code: CoreErrorCode, message: string) {
    super(message);
    this.name = "CoreError";
    this.code = code;
  }
}
