// 곡 추가: what is being entered is kept on this device as it is typed, so it
// survives the app being closed (a phone drops apps left in the background) and
// is picked up the next time the form opens. Links and sheets are stored under
// the id the song will get. Leaving the form without saving throws it all away,
// files included.
import type { Tempo } from "../types";
import { getSongById, newUserId } from "./catalog";
import { getSongAttach, removeSongAttach } from "./songAttach";
import { removeSheetEverywhere } from "./attachments";
import { whenSynced } from "./sync";

export interface DraftForm {
  title: string;
  keys: string[];
  tempos: Tempo[];
  themes: string[];
  hymnNo: string;
  isHymn: boolean;
}
export interface SongDraft {
  id: string;
  /** what had been entered, when this draft was left behind by a closed app */
  form?: DraftForm;
  resumed?: boolean;
}

// drafts whose form hasn't been closed: open now, or cut off by the app closing
const LS = "wl.songDrafts";
const DAY = 24 * 60 * 60 * 1000;
type Pending = Record<string, { at: number; form?: DraftForm }>;
function pending(): Pending {
  const out: Pending = {};
  try {
    const o = JSON.parse(localStorage.getItem(LS) || "{}");
    if (!o || typeof o !== "object" || Array.isArray(o)) return out;
    for (const [id, v] of Object.entries<any>(o)) {
      // a bare time is the older record, from before the form was kept
      if (typeof v === "number") out[id] = { at: v };
      else if (v && typeof v.at === "number") out[id] = { at: v.at, form: readForm(v.form) };
    }
  } catch {
    /* unreadable: nothing to pick up */
  }
  return out;
}
function setPending(o: Pending) {
  try {
    localStorage.setItem(LS, JSON.stringify(o));
  } catch {
    /* quota — the draft just won't survive the app closing */
  }
}
function readForm(f: any): DraftForm | undefined {
  if (!f || typeof f !== "object") return undefined;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  return {
    title: typeof f.title === "string" ? f.title : "",
    keys: list(f.keys),
    tempos: list(f.tempos) as Tempo[],
    themes: list(f.themes),
    hymnNo: typeof f.hymnNo === "string" ? f.hymnNo : "",
    isHymn: f.isHymn === true,
  };
}
const hasContent = (id: string, f?: DraftForm) =>
  !!getSongAttach(id) ||
  (!!f && !!(f.title.trim() || f.keys.length || f.tempos.length || f.themes.length || f.hymnNo || f.isHymn));

// A draft in the record may also be open in another tab right now. Its page
// holds a lock on it; the browser lets go of that however the page ends.
const locks = new Map<string, { got: Promise<boolean>; release: () => void }>();
function hold(id: string): Promise<boolean> {
  const mine = locks.get(id);
  if (mine) return mine.got;
  let release = () => {};
  const until = new Promise<void>((r) => (release = r));
  const got = !navigator.locks
    ? Promise.resolve(true)
    : new Promise<boolean>((res) => {
        navigator.locks
          .request("wl-draft:" + id, { ifAvailable: true }, (lock) => {
            res(!!lock);
            return lock ? until : undefined;
          })
          .catch(() => res(true));
      });
  locks.set(id, { got, release });
  void got.then((ok) => {
    if (!ok) locks.delete(id);
  });
  return got;
}

export const newDraft = (): SongDraft => ({ id: newUserId() });
export const hasDraftLeft = () => Object.keys(pending()).length > 0;
/** The most recent draft cut off by the app closing, or null. */
export async function takeDraftLeft(): Promise<SongDraft | null> {
  const left = Object.entries(pending()).sort((a, b) => b[1].at - a[1].at);
  for (const [id, { form }] of left)
    if (!getSongById(id) && hasContent(id, form) && (await hold(id))) return { id, form, resumed: true };
  return null;
}

const discarded = new Set<string>();
/** True once a draft was left unsaved: a sheet that finishes saving after that
 *  has no song to go to and must be deleted instead of attached. */
export const isDiscardedDraft = (id: string) => discarded.has(id);

const closing = new Map<string, ReturnType<typeof setTimeout>>();
export function openDraft(id: string) {
  clearTimeout(closing.get(id));
  closing.delete(id);
  discarded.delete(id);
  void hold(id);
  // Clear out old ones nobody picked up. Only with the account's songs in, so a
  // song saved elsewhere isn't taken for a draft, and not one another tab has.
  whenSynced(() => {
    for (const [old, { at }] of Object.entries(pending()))
      if (old !== id && !(Date.now() - at < DAY)) void hold(old).then((ok) => ok && finish(old));
  });
}
/** Keep what's in the form so far. */
export function saveDraft(id: string, form: DraftForm) {
  if (hasContent(id, form)) setPending({ ...pending(), [id]: { at: Date.now(), form } });
  else forget(id);
}
/** The form closed: saved, the attachments are the song's; otherwise they go.
 *  (A tick later: React's development double-mount closes and reopens it.) */
export function closeDraft(id: string) {
  closing.set(id, setTimeout(() => finish(id), 0));
}
function forget(id: string) {
  const { [id]: gone, ...rest } = pending();
  if (gone) setPending(rest);
}
function finish(id: string) {
  closing.delete(id);
  forget(id);
  locks.get(id)?.release();
  locks.delete(id);
  if (getSongById(id)) return;
  discarded.add(id);
  const a = getSongAttach(id);
  if (!a) return;
  removeSongAttach(id);
  const files = [...(a.sheets ?? []), ...Object.values(a.sheetOrigins ?? {}).map((o) => o.aid)];
  for (const aid of new Set(files)) void removeSheetEverywhere(aid);
}
