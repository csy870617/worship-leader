// 곡 추가: links and sheets can be put on a song before it is saved. They're
// stored under the id the song will get; if the form is left without saving,
// they're thrown away here, files included.
import { getSongById } from "./catalog";
import { getSongAttach, removeSongAttach } from "./songAttach";
import { removeSheetEverywhere } from "./attachments";
import { whenSynced } from "./sync";

// drafts not closed yet, on this device: what the app was closed (or killed by
// the phone) in the middle of is cleaned up the next time the form opens
const LS = "wl.songDrafts";
const DAY = 24 * 60 * 60 * 1000;
function pending(): Record<string, number> {
  try {
    const o = JSON.parse(localStorage.getItem(LS) || "{}");
    return o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}
function setPending(o: Record<string, number>) {
  try {
    localStorage.setItem(LS, JSON.stringify(o));
  } catch {
    /* quota — only the later clean-up is lost */
  }
}

const discarded = new Set<string>();
/** True once a draft was left unsaved: a sheet that finishes saving after that
 *  has no song to go to and must be deleted instead of attached. */
export const isDiscardedDraft = (id: string) => discarded.has(id);

export function openDraft(id: string) {
  discarded.delete(id);
  setPending({ ...pending(), [id]: Date.now() });
  // a day's grace, as the form may still be open in another tab; and only with
  // the account's songs in, so a song saved elsewhere isn't taken for a draft
  whenSynced(() => {
    for (const [old, at] of Object.entries(pending()))
      if (old !== id && !(Date.now() - at < DAY)) closeDraft(old);
  });
}

/** The form closed: saved, the attachments are the song's; otherwise they go. */
export function closeDraft(id: string) {
  const { [id]: _done, ...rest } = pending();
  setPending(rest);
  if (getSongById(id)) return;
  discarded.add(id);
  const a = getSongAttach(id);
  if (!a) return;
  removeSongAttach(id);
  const files = [...(a.sheets ?? []), ...Object.values(a.sheetOrigins ?? {}).map((o) => o.aid)];
  for (const aid of new Set(files)) void removeSheetEverywhere(aid);
}
