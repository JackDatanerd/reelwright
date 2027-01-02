// Deleting the account. The answer can be lost on the way back (a dropped connection, a closed tab), and the copies in
// this browser must still go. So it is noted that deletion was asked for, and looked into until it is known.
import { ApiError, api, signInState } from "./api";
import { clearRecoveries } from "./recovery";
import { supabase } from "./supabase";

const ASKED = "rw-deleting:";
const asked = (owner: string): boolean => { try { return localStorage.getItem(ASKED + owner) !== null; } catch { return false; } };
const note = (owner: string) => { try { localStorage.setItem(ASKED + owner, "1"); } catch { /* no storage */ } };
const forget = (owner: string) => { try { localStorage.removeItem(ASKED + owner); } catch { /* no storage */ } };
/** Who this browser was asked to delete and has not yet settled. */
export const pendingDeletions = (): string[] => {
  try { return Object.keys(localStorage).filter((k) => k.startsWith(ASKED)).map((k) => k.slice(ASKED.length)); } catch { return []; }
};

/** true = the account is gone, false = it is still there, null = it could not be found out. */
async function gone(): Promise<boolean | null> {
  try {
    const { data, error } = await supabase().auth.getUser();
    if (data.user) return false;
    return (error as { code?: string } | null)?.code === "user_not_found" ? true : null;
  } catch { return null; }
}

async function finish(owner: string): Promise<void> {
  // Signed out first: a tab that still saw the session would take the mark away again.
  await supabase().auth.signOut({ scope: "local" }).catch(() => null);
  await clearRecoveries(owner);
  forget(owner);
}

/** Delete the account. Resolves when it is gone; throws the API's error when it is not, or cannot be told. */
export async function deleteAccount(owner: string): Promise<void> {
  const before = asked(owner);
  note(owner);
  try {
    await api("/api/account", { method: "DELETE", body: { confirm: "delete" } });
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 0;
    // A sign-in that is refused altogether, after an earlier request went unanswered: that one did its work.
    if (status === 401 && before && (await signInState()).state === "out") return finish(owner);
    if (status === 0 || status === 401 || status >= 500) {
      if ((await gone()) === true) return finish(owner);
      if (status === 401 && !before) forget(owner);
    } else forget(owner); // a clear refusal: nothing was deleted
    throw e;
  }
  await finish(owner);
}

/** When the home page opens: settle a deletion whose answer never arrived. `signedInAs` is null when signed out. */
export async function settleDeletion(signedInAs: string | null): Promise<void> {
  for (const owner of pendingDeletions()) {
    if (signedInAs === null) await finish(owner);
    else if (owner === signedInAs) {
      const is = await gone();
      if (is === true) await finish(owner);
      else if (is === false) forget(owner);
    }
  }
}
