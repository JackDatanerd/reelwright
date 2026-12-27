/** Refusals any request can get, so that every screen can say them. */
export const COMMON_TEXT: Record<string, string> = {
  unauthorized: "You are signed out. Sign in again (in a new tab keeps this page as it is), then try again.",
  auth_unavailable: "Sign-in cannot be checked right now. Try again in a moment.",
  network: "Network error. Check your connection and try again.",
  not_found: "That no longer exists. Reload the page.",
  bad_request: "The request was not understood. Reload the page and try again.",
  internal: "Something failed on our side. Try again in a moment.",
  bad_response: "The server sent a reply that could not be read. Try again in a moment.",
  invalid_project: "This project has a problem that needs a reload before this can be done.",
  document_too_large: "The project is full. Remove a video's script (Script tab) first.",
};
