// Attachments (YouTube link + sheet images + sheet text annotations) live with
// the SONG, keyed by song id — so once you attach them they follow the song
// into any conti and survive remove/re-add. Persisted to localStorage and
// synced to the cloud like the rest of the user's data.
import { useSyncExternalStore } from "react";
import type { SheetStroke, SheetText } from "./useConti";
import { getContiState, renameHiddenSheet, renamePlayLink, setContiState } from "./useConti";
import { sortKeys } from "./keys";

export interface SongAttach {
  note?: string; // 송폼 — song form / arrangement notes (e.g. V1, C, Tag)
  memo?: string; // 메모 — free-form memo
  youtube?: string;
  /** More YouTube links after the first (other versions, live takes…). The
   *  first stays in `youtube`, which the conti list and older versions use. */
  youtubeMore?: string[];
  /** The links checked to go into the conti's YouTube playlist. Unset: just
   *  the first link (see playlistLinks). */
  youtubePlay?: string[];
  /** What each link is, in the user's words (link → "라이브", "G코드 버전"…). */
  youtubeNotes?: Record<string, string>;
  sheets?: string[]; // attachment ids (Drive fileId or local id)
  sheetTexts?: Record<string, SheetText[]>; // text annotations per sheet
  sheetDraws?: Record<string, SheetStroke[]>; // pen / highlighter strokes per sheet
  /** Which key each sheet belongs to (attachment id → key, e.g. "G").
   *  A sheet with no entry is shared: it shows for every key. */
  sheetKeys?: Record<string, string>;
  /** The untouched upload a cropped sheet came from, so a crop can always be
   *  undone: cropped attachment id → { the original's id, the crop taken }. */
  sheetOrigins?: Record<string, SheetOrigin>;
}
export interface SheetOrigin {
  aid: string;
  crop?: { x: number; y: number; w: number; h: number };
  /** The frame that was drawn. `crop` also takes in the white strips added
   *  above and below it; a re-crop opens on exactly this frame. */
  frame?: { x: number; y: number; w: number; h: number };
}

/** The keys chosen for a song in a conti — more than one when it modulates
 *  (e.g. F then G). Kept comma-joined in the item's `key` ("F,G"), so sync,
 *  share links and older data need no new field. */
export function chosenKeys(key?: string | null): string[] {
  return key ? sortKeys(key.split(",").filter(Boolean)) : [];
}

/** A conti item with only the chosen keys its song still has: one taken off the
 *  song since would go on being shown, with no button left to clear it. */
export function withSongKeys<T extends { key?: string }>(item: T, songKeys: string[]): T {
  const chosen = chosenKeys(item.key);
  const left = chosen.filter((k) => songKeys.includes(k));
  return left.length === chosen.length ? item : { ...item, key: left.join(",") || undefined };
}

/** Sheets to show for the chosen key(s): the ones tagged with any of them plus
 *  every untagged (shared) sheet, in the song's own sheet order. With no key
 *  chosen — or no per-key tagging at all — every sheet is returned. */
export function sheetsForKey(a: SongAttach | undefined, key?: string | null): string[] {
  const sheets = a?.sheets ?? [];
  const tags = a?.sheetKeys;
  const keys = chosenKeys(key);
  if (!keys.length || !tags) return sheets;
  const matching = sheets.filter((aid) => !tags[aid] || keys.includes(tags[aid]));
  // never hide everything: a key with no sheets of its own falls back to all
  return matching.length ? matching : sheets;
}
/** The 송폼 a conti shows for a song: its own if it has one, else the song's. */
export function contiForm(a: SongAttach | undefined, item: { form?: string }): string {
  return item.form ?? a?.note ?? "";
}
/** The sheets a conti shows for a song: those for its chosen key(s), minus the
 *  ones unchecked in that conti (which may be all of them). */
export function contiSheets(
  a: SongAttach | undefined,
  item: { key?: string; hideSheets?: string[] }
): string[] {
  const sheets = sheetsForKey(a, item.key);
  return item.hideSheets ? sheets.filter((aid) => !item.hideSheets!.includes(aid)) : sheets;
}
type Store = Record<string, SongAttach>;
const LS = "wl.songAttach";

const rectOf = (c: any) =>
  c && ["x", "y", "w", "h"].every((f) => typeof c[f] === "number")
    ? { x: c.x as number, y: c.y as number, w: c.w as number, h: c.h as number }
    : undefined;

function sanitizeAttach(a: any): SongAttach | null {
  if (!a || typeof a !== "object") return null;
  const out: SongAttach = {};
  if (typeof a.note === "string" && a.note.trim()) out.note = a.note;
  if (typeof a.memo === "string" && a.memo.trim()) out.memo = a.memo;
  if (typeof a.youtube === "string" && a.youtube) out.youtube = a.youtube;
  if (Array.isArray(a.youtubeMore)) {
    const more = a.youtubeMore.filter((x: any) => typeof x === "string" && x.trim());
    if (more.length) out.youtubeMore = more;
  }
  // kept even when empty (nothing checked), but only while there are links
  if (out.youtube && Array.isArray(a.youtubePlay)) {
    out.youtubePlay = a.youtubePlay.filter((x: any) => typeof x === "string" && x);
  }
  if (a.youtubeNotes && typeof a.youtubeNotes === "object" && !Array.isArray(a.youtubeNotes)) {
    const links = youtubeLinks(out);
    const notes = Object.entries(a.youtubeNotes).filter(
      (e): e is [string, string] => links.includes(e[0]) && typeof e[1] === "string" && !!e[1].trim()
    );
    if (notes.length) out.youtubeNotes = Object.fromEntries(notes);
  }
  if (Array.isArray(a.sheets)) {
    const s = a.sheets.filter((x: any) => typeof x === "string" && x);
    if (s.length) out.sheets = s;
  }
  // annotations keyed by a sheet id that's no longer in `sheets` are orphans
  // (e.g. the sheet was deleted on another device mid-edit); dropping them here
  // self-heals existing docs on every load/update/cloud apply
  const liveSheets = new Set(out.sheets ?? []);
  if (a.sheetTexts && typeof a.sheetTexts === "object" && !Array.isArray(a.sheetTexts)) {
    const st: Record<string, SheetText[]> = {};
    for (const [k, v] of Object.entries(a.sheetTexts)) {
      if (!liveSheets.has(k)) continue;
      if (!Array.isArray(v)) continue;
      const arr = (v as any[])
        .filter((t) => t && typeof t.text === "string" && t.text && typeof t.x === "number" && typeof t.y === "number")
        .map((t) => ({
          x: t.x,
          y: t.y,
          text: String(t.text),
          color: typeof t.color === "string" ? t.color : "#ef4444",
          size: typeof t.size === "number" ? t.size : 0.045,
        }));
      if (arr.length) st[k] = arr;
    }
    if (Object.keys(st).length) out.sheetTexts = st;
  }
  if (a.sheetDraws && typeof a.sheetDraws === "object" && !Array.isArray(a.sheetDraws)) {
    const sd: Record<string, SheetStroke[]> = {};
    for (const [k, v] of Object.entries(a.sheetDraws)) {
      if (!liveSheets.has(k)) continue;
      if (!Array.isArray(v)) continue;
      const arr = (v as any[])
        .map((s): SheetStroke | null => {
          const points = Array.isArray(s?.points)
            ? s.points
                .filter((p: any) => p && typeof p.x === "number" && typeof p.y === "number")
                .map((p: any) => ({ x: p.x, y: p.y }))
            : [];
          if (points.length < 2) return null;
          const stroke: SheetStroke = {
            points,
            color: typeof s.color === "string" ? s.color : "#eab308",
            width: typeof s.width === "number" ? s.width : 0.01,
          };
          if (s.highlight === true) stroke.highlight = true;
          return stroke;
        })
        .filter((s): s is SheetStroke => s !== null);
      if (arr.length) sd[k] = arr;
    }
    if (Object.keys(sd).length) out.sheetDraws = sd;
  }
  // per-sheet key tags; entries for sheets that no longer exist are dropped
  if (a.sheetKeys && typeof a.sheetKeys === "object" && !Array.isArray(a.sheetKeys)) {
    const sk: Record<string, string> = {};
    for (const [k, v] of Object.entries(a.sheetKeys)) {
      if (!liveSheets.has(k)) continue;
      if (typeof v === "string" && v) sk[k] = v;
    }
    if (Object.keys(sk).length) out.sheetKeys = sk;
  }
  // the untouched upload behind a cropped sheet
  if (a.sheetOrigins && typeof a.sheetOrigins === "object" && !Array.isArray(a.sheetOrigins)) {
    const so: Record<string, SheetOrigin> = {};
    for (const [k, v] of Object.entries(a.sheetOrigins as Record<string, any>)) {
      if (!liveSheets.has(k) || !v || typeof v.aid !== "string" || !v.aid) continue;
      const o: SheetOrigin = { aid: v.aid };
      const crop = rectOf(v.crop);
      if (crop) o.crop = crop;
      const frame = rectOf(v.frame);
      if (frame) o.frame = frame;
      so[k] = o;
    }
    if (Object.keys(so).length) out.sheetOrigins = so;
  }
  return Object.keys(out).length ? out : null;
}

function sanitizeStore(o: any): Store {
  const out: Store = {};
  if (o && typeof o === "object" && !Array.isArray(o)) {
    for (const [k, v] of Object.entries(o)) {
      const a = sanitizeAttach(v);
      if (a) out[k] = a;
    }
  }
  return out;
}

function load(): Store {
  try {
    return sanitizeStore(JSON.parse(localStorage.getItem(LS) || "{}"));
  } catch {
    return {};
  }
}

let store: Store = load();
let version = 0;
const listeners = new Set<() => void>();
function emit() {
  // persistence is best-effort: a quota error must not abort the in-memory update
  try {
    localStorage.setItem(LS, JSON.stringify(store));
  } catch (e) {
    console.warn("[songAttach] persist failed", e);
  }
  version++;
  listeners.forEach((l) => l());
}

export function getSongAttach(id: string): SongAttach | undefined {
  return store[id];
}
export function getSongAttachStore(): Store {
  return store;
}
export function setSongAttachStore(next: Record<string, SongAttach>) {
  store = sanitizeStore(next);
  emit();
}
export function subscribeSongAttach(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function update(id: string, fn: (a: SongAttach) => SongAttach) {
  const next = sanitizeAttach(fn(store[id] ?? {}));
  if (next) store = { ...store, [id]: next };
  else {
    const { [id]: _omit, ...rest } = store;
    store = rest;
  }
  emit();
}

/** Drop everything attached to a song (the sheet files are the caller's). */
export function removeSongAttach(id: string) {
  update(id, () => ({}));
}
export function setSongNote(id: string, note: string) {
  update(id, (a) => ({ ...a, note: note.trim() ? note : undefined }));
}
export function setSongMemo(id: string, memo: string) {
  update(id, (a) => ({ ...a, memo: memo.trim() ? memo : undefined }));
}
/** Give a duplicated song the original's 송폼, memo and YouTube links (its
 *  sheets are copied as new files by copySongSheets). */
export function copySongTexts(fromId: string, toId: string) {
  const a = store[fromId];
  if (!a) return;
  const { note, memo, youtube, youtubeMore, youtubePlay, youtubeNotes } = a;
  update(toId, (b) => ({ ...b, note, memo, youtube, youtubeMore, youtubePlay, youtubeNotes }));
}
/** Every YouTube link of a song, the first one first. */
export function youtubeLinks(a?: SongAttach | null): string[] {
  return a ? [a.youtube, ...(a.youtubeMore ?? [])].filter((u): u is string => !!u) : [];
}
/** The links that go into a conti's YouTube playlist, in link order: the ones
 *  checked for that conti (`pick`), else the ones checked on the song, else
 *  the first link. A lone link always goes in. */
export function playlistLinks(a?: SongAttach | null, pick?: string[]): string[] {
  const links = youtubeLinks(a);
  const chosen = links.length > 1 ? pick ?? a?.youtubePlay : undefined;
  return chosen ? links.filter((u) => chosen.includes(u)) : links.slice(0, 1);
}
/** Set, change or (empty `url`) remove the link at `index` (0 = the first; an
 *  index past the end adds one). Removing the first moves the next one up. */
export function setSongYoutubeAt(id: string, index: number, url: string | null) {
  const old: string | undefined = youtubeLinks(store[id])[index];
  const v = url?.trim();
  let twice = false;
  update(id, (a) => {
    const links = youtubeLinks(a);
    if (v) {
      if (index < links.length) links[index] = v;
      else links.push(v);
    } else if (index < links.length) links.splice(index, 1);
    // an edited link stays checked for the playlist; a removed one drops out
    // (unless the same link is in the list a second time).
    // Down to one link there's nothing to choose: start over from "the first"
    twice = links.includes(old);
    const now = [...(twice ? [old] : []), ...(v ? [v] : [])];
    const play = links.length > 1 ? a.youtubePlay?.flatMap((u) => (u === old ? now : [u])) : undefined;
    // its note goes along too (sanitizing drops the notes of links that are gone)
    const notes = { ...a.youtubeNotes };
    if (old && v && notes[old]) notes[v] = notes[old];
    const [first, ...more] = links;
    return {
      ...a,
      youtube: first,
      youtubeMore: more.length ? more : undefined,
      youtubePlay: play,
      youtubeNotes: notes,
    };
  });
  // and every conti that checked it for its own playlist follows along
  if (old && old !== v && !twice) renamePlayLink(id, old, v || null);
}
/** Move the link at `from` to `to`; playlists play in this order. What was
 *  checked stays checked — also when that was just "the first link". */
export function moveSongYoutube(id: string, from: number, to: number) {
  update(id, (a) => {
    const links = youtubeLinks(a);
    if (from === to || !links[from] || !links[to]) return a;
    const play = playlistLinks(a);
    links.splice(to, 0, links.splice(from, 1)[0]);
    const [first, ...more] = links;
    return { ...a, youtube: first, youtubeMore: more, youtubePlay: play };
  });
}
/** Note what a link is ("" clears it). */
export function setSongYoutubeNote(id: string, url: string, note: string) {
  update(id, (a) => ({ ...a, youtubeNotes: { ...a.youtubeNotes, [url]: note } }));
}
/** Check / uncheck a link on the song: the choice contis use unless they made their own. */
export function toggleSongYoutubePlay(id: string, url: string) {
  update(id, (a) => {
    const cur = playlistLinks(a);
    const next = cur.includes(url) ? cur.filter((u) => u !== url) : [...cur, url];
    return { ...a, youtubePlay: youtubeLinks(a).filter((u) => next.includes(u)) };
  });
}
export function addSongSheet(id: string, aid: string, key?: string | null) {
  update(id, (a) => {
    const next: SongAttach = { ...a, sheets: [...(a.sheets ?? []), aid] };
    if (key) next.sheetKeys = { ...(a.sheetKeys ?? {}), [aid]: key };
    return next;
  });
}
/** Tag a sheet with the key it belongs to; null clears it (shared sheet). */
export function setSongSheetKey(id: string, aid: string, key: string | null) {
  update(id, (a) => {
    const sk = { ...(a.sheetKeys ?? {}) };
    if (key) sk[aid] = key;
    else delete sk[aid];
    return { ...a, sheetKeys: sk };
  });
}
/** Replace the sheet order of a song (drag-and-drop commit). Keeps only the
 *  ids that already belong to the song, so a stale list can't add/drop sheets. */
export function setSongSheets(id: string, order: string[]) {
  update(id, (a) => {
    const current = a.sheets ?? [];
    const next = order.filter((x) => current.includes(x));
    // guard: only accept a pure reordering of the same set
    if (next.length !== current.length) return a;
    return { ...a, sheets: next };
  });
}
/** Remove a sheet from a song. Returns the id of the untouched original it was
 *  cropped from (when one was kept and isn't itself still on the song), so the
 *  caller can delete that file too instead of leaving it orphaned. */
export function removeSongSheet(id: string, aid: string): string | null {
  const originAid = store[id]?.sheetOrigins?.[aid]?.aid ?? null;
  update(id, (a) => {
    const sheets = (a.sheets ?? []).filter((x) => x !== aid);
    const st = { ...(a.sheetTexts ?? {}) };
    delete st[aid];
    const sd = { ...(a.sheetDraws ?? {}) };
    delete sd[aid];
    const sk = { ...(a.sheetKeys ?? {}) };
    delete sk[aid];
    const so = { ...(a.sheetOrigins ?? {}) };
    delete so[aid];
    return { ...a, sheets, sheetTexts: st, sheetDraws: sd, sheetKeys: sk, sheetOrigins: so };
  });
  renameHiddenSheet(id, aid, null);
  return originAid && !(store[id]?.sheets ?? []).includes(originAid) ? originAid : null;
}
/** The untouched upload a sheet was cropped from, if it was kept. */
export function sheetOrigin(id: string, aid: string): SheetOrigin | undefined {
  return store[id]?.sheetOrigins?.[aid];
}
/** Remember the upload a cropped sheet came from. */
export function setSongSheetOrigin(
  id: string,
  aid: string,
  origin: SheetOrigin
) {
  update(id, (a) => ({ ...a, sheetOrigins: { ...(a.sheetOrigins ?? {}), [aid]: origin } }));
}
/**
 * Put the untouched upload back in place of its cropped sheet. Text and strokes
 * move with it — the crop mapping run backwards, so what sat on the cropped
 * image lands on the same spot of the full one.
 */
export function restoreSongSheetOriginal(id: string, aid: string): string | null {
  const origin = store[id]?.sheetOrigins?.[aid];
  if (!origin) return null;
  const crop = origin.crop;
  // what was written in the white strips a crop adds above and below the sheet
  // has no spot on the original (it maps past its edge): keep it on the image
  const c01 = (v: number) => Math.min(1, Math.max(0, v));
  update(id, (a) => {
    const sheets = (a.sheets ?? []).map((x) => (x === aid ? origin.aid : x));
    const st = { ...(a.sheetTexts ?? {}) };
    const oldT = st[aid];
    delete st[aid];
    if (oldT && oldT.length) {
      st[origin.aid] = crop
        ? oldT.map((t) => ({
            ...t,
            x: c01(crop.x + t.x * crop.w),
            y: c01(crop.y + t.y * crop.h),
            size: t.size * crop.w,
          }))
        : oldT;
    }
    const sd = { ...(a.sheetDraws ?? {}) };
    const oldD = sd[aid];
    delete sd[aid];
    if (oldD && oldD.length) {
      sd[origin.aid] = crop
        ? oldD.map((s) => ({
            ...s,
            points: s.points.map((p) => ({ x: c01(crop.x + p.x * crop.w), y: c01(crop.y + p.y * crop.h) })),
            width: s.width * crop.w,
          }))
        : oldD;
    }
    const sk = { ...(a.sheetKeys ?? {}) };
    const key = sk[aid];
    delete sk[aid];
    if (key) sk[origin.aid] = key;
    const so = { ...(a.sheetOrigins ?? {}) };
    delete so[aid];
    return { ...a, sheets, sheetTexts: st, sheetDraws: sd, sheetKeys: sk, sheetOrigins: so };
  });
  renameHiddenSheet(id, aid, origin.aid);
  return origin.aid;
}
export function replaceSongSheet(
  id: string,
  oldAid: string,
  newAid: string,
  crop?: { x: number; y: number; w: number; h: number },
) {
  update(id, (a) => {
    const sheets = (a.sheets ?? []).map((x) => (x === oldAid ? newAid : x));
    const st = { ...(a.sheetTexts ?? {}) };
    const old = st[oldAid];
    delete st[oldAid];
    // Remap text annotations into the cropped region: positions and sizes are
    // fractions of the image, so divide by the crop's width/height and drop any
    // text whose anchor falls outside the new frame.
    if (crop && crop.w > 0 && crop.h > 0 && old && old.length) {
      const mapped = old
        .map((t) => ({
          ...t,
          x: (t.x - crop.x) / crop.w,
          y: (t.y - crop.y) / crop.h,
          size: t.size / crop.w,
        }))
        .filter((t) => t.x >= 0 && t.x <= 1 && t.y >= 0 && t.y <= 1);
      if (mapped.length) st[newAid] = mapped;
    }
    // Remap pen / highlighter strokes the same way; keep a stroke if any of its
    // points still falls inside the new frame.
    const sd = { ...(a.sheetDraws ?? {}) };
    const oldD = sd[oldAid];
    delete sd[oldAid];
    if (crop && crop.w > 0 && crop.h > 0 && oldD && oldD.length) {
      const mappedD = oldD
        .map((s) => ({
          ...s,
          points: s.points.map((p) => ({ x: (p.x - crop.x) / crop.w, y: (p.y - crop.y) / crop.h })),
          width: s.width / crop.w,
        }))
        .filter((s) => s.points.some((p) => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1));
      if (mappedD.length) sd[newAid] = mappedD;
    }
    // a re-crop keeps the sheet's key tag, just under the new attachment id
    const sk = { ...(a.sheetKeys ?? {}) };
    const oldKey = sk[oldAid];
    delete sk[oldAid];
    if (oldKey) sk[newAid] = oldKey;
    // a second crop still points back at the very first upload, and the crop
    // it records is the two crops combined
    const so = { ...(a.sheetOrigins ?? {}) };
    const prev = so[oldAid];
    delete so[oldAid];
    if (prev) {
      const pc = prev.crop;
      so[newAid] =
        pc && crop
          ? {
              aid: prev.aid,
              crop: {
                x: pc.x + crop.x * pc.w,
                y: pc.y + crop.y * pc.h,
                w: pc.w * crop.w,
                h: pc.h * crop.h,
              },
            }
          : { aid: prev.aid, crop: pc ?? crop };
    }
    return { ...a, sheets, sheetTexts: st, sheetDraws: sd, sheetKeys: sk, sheetOrigins: so };
  });
  renameHiddenSheet(id, oldAid, newAid);
}
export function setSongSheetTexts(id: string, aid: string, list: SheetText[]) {
  update(id, (a) => {
    const st = { ...(a.sheetTexts ?? {}) };
    if (list.length) st[aid] = list;
    else delete st[aid];
    return { ...a, sheetTexts: st };
  });
}
export function setSongSheetDraws(id: string, aid: string, list: SheetStroke[]) {
  update(id, (a) => {
    const sd = { ...(a.sheetDraws ?? {}) };
    if (list.length) sd[aid] = list;
    else delete sd[aid];
    return { ...a, sheetDraws: sd };
  });
}

/** One-time: move attachments that used to live on conti items into the song store. */
export function migrateFromContis() {
  const s = getContiState();
  let changed = false;
  const contis = s.contis.map((c) => ({
    ...c,
    items: c.items.map((it: any) => {
      if (it.note || it.youtube || it.sheets || it.sheetTexts) {
        changed = true;
        const cur = store[it.id] ?? {};
        const clean = sanitizeAttach({
          note: cur.note ?? it.note,
          youtube: cur.youtube ?? it.youtube,
          sheets: cur.sheets ?? it.sheets,
          sheetTexts: cur.sheetTexts ?? it.sheetTexts,
        });
        if (clean) store[it.id] = clean;
        const { note, youtube, sheets, sheetTexts, ...rest } = it;
        return rest;
      }
      return it;
    }),
  }));
  if (changed) {
    emit();
    setContiState({ contis, activeId: s.activeId });
  }
}

export function useSongAttach(): Store {
  useSyncExternalStore(subscribeSongAttach, () => version, () => version);
  return store;
}
