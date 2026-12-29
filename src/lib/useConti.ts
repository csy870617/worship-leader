import { useCallback, useEffect, useState } from "react";

const KEY = "wl.contis";
const LEGACY = "wl.conti"; // previous single-conti storage

export interface SheetText {
  x: number; // 0..1 — center position relative to image width
  y: number; // 0..1 — center position relative to image height
  text: string;
  color: string; // hex
  size: number; // font size as a fraction of image width
}
export interface SheetStroke {
  points: { x: number; y: number }[]; // 0..1 — x by image width, y by image height
  color: string; // hex
  width: number; // stroke width as a fraction of image width
  highlight?: boolean; // semi-transparent marker (형광펜) vs. opaque pen (그리기)
}
export interface ContiItem {
  id: string;
  note?: string;
  /** 송폼 for THIS conti only ("" = none here); unset: the song's own, which
   *  every conti shares (see contiForm) */
  form?: string;
  key?: string; // chosen key(s) when the song has several — "F" or "F,G" (see chosenKeys)
  youtube?: string; // custom YouTube URL
  /** the song's YouTube links checked for THIS conti's playlist; unset: the
   *  ones checked on the song (see playlistLinks) */
  play?: string[];
  /** the song's sheets left out of THIS conti (attachment ids). The hidden ones
   *  are kept, not the shown ones, so a sheet added later simply shows. */
  hideSheets?: string[];
  sheets?: string[]; // sheet-music attachment ids (stored in IndexedDB)
  sheetTexts?: Record<string, SheetText[]>; // text annotations per sheet (by attachment id)
}
export interface Conti {
  id: string;
  name: string;
  items: ContiItem[];
  note?: string; // 묵상노트 — free-form meditation memo for this conti
}
interface State {
  contis: Conti[];
  activeId: string;
}

const newId = () => "c_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

function sanitizeItems(arr: unknown): ContiItem[] {
  return Array.isArray(arr)
    ? arr
        .filter((x: any) => x && typeof x.id === "string")
        .map((x: any) => {
          const it: ContiItem = { id: x.id };
          if (x.note) it.note = String(x.note);
          if (typeof x.form === "string") it.form = x.form; // kept when empty
          if (typeof x.key === "string" && x.key) it.key = x.key;
          if (typeof x.youtube === "string" && x.youtube) it.youtube = x.youtube;
          if (Array.isArray(x.play)) it.play = x.play.filter((u: any) => typeof u === "string" && u);
          if (Array.isArray(x.hideSheets)) {
            const h = x.hideSheets.filter((v: any) => typeof v === "string" && v);
            if (h.length) it.hideSheets = h;
          }
          if (Array.isArray(x.sheets)) {
            const s = x.sheets.filter((v: any) => typeof v === "string" && v);
            if (s.length) it.sheets = s;
          }
          if (x.sheetTexts && typeof x.sheetTexts === "object" && !Array.isArray(x.sheetTexts)) {
            const out: Record<string, SheetText[]> = {};
            for (const [k, v] of Object.entries(x.sheetTexts)) {
              if (!Array.isArray(v)) continue;
              const arr = v
                .filter(
                  (t: any) =>
                    t &&
                    typeof t.text === "string" &&
                    t.text &&
                    typeof t.x === "number" &&
                    typeof t.y === "number"
                )
                .map((t: any) => ({
                  x: t.x,
                  y: t.y,
                  text: String(t.text),
                  color: typeof t.color === "string" ? t.color : "#ef4444",
                  size: typeof t.size === "number" ? t.size : 0.045,
                }));
              if (arr.length) out[k] = arr;
            }
            if (Object.keys(out).length) it.sheetTexts = out;
          }
          return it;
        })
    : [];
}
function sanitizeConti(c: any): Conti | null {
  if (!c || typeof c.id !== "string") return null;
  const out: Conti = {
    id: c.id,
    name: typeof c.name === "string" && c.name ? c.name : "콘티",
    items: sanitizeItems(c.items),
  };
  if (typeof c.note === "string" && c.note) out.note = c.note;
  return out;
}

function load(): State {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const o = JSON.parse(raw);
      const contis = Array.isArray(o?.contis)
        ? o.contis.map(sanitizeConti).filter((c: Conti | null): c is Conti => !!c)
        : [];
      if (contis.length) {
        const activeId = contis.some((c: Conti) => c.id === o.activeId) ? o.activeId : contis[0].id;
        return { contis, activeId };
      }
    }
    // migrate a previously-saved single conti
    const legacyRaw = localStorage.getItem(LEGACY);
    const items = legacyRaw ? sanitizeItems(JSON.parse(legacyRaw)) : [];
    const c: Conti = { id: newId(), name: "콘티 1", items };
    return { contis: [c], activeId: c.id };
  } catch {
    const c: Conti = { id: newId(), name: "콘티 1", items: [] };
    return { contis: [c], activeId: c.id };
  }
}

let state: State = load();
const listeners = new Set<(s: State) => void>();
function commit(next: State) {
  state = next;
  // persistence is best-effort: a quota error must not abort the in-memory
  // update or the listeners that re-render from it
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (e) {
    console.warn("[conti] persist failed", e);
  }
  for (const l of listeners) l(state);
}

const active = (s: State = state) => s.contis.find((c) => c.id === s.activeId) ?? s.contis[0];
function mutateActive(fn: (items: ContiItem[]) => ContiItem[]) {
  const a = active();
  commit({ ...state, contis: state.contis.map((c) => (c.id === a.id ? { ...c, items: fn(c.items) } : c)) });
}

/** Set the active conti's own 송폼 for a song; null goes back to the song's. */
export function setContiForm(songId: string, form: string | null) {
  mutateActive((items) =>
    items.map((i) => {
      if (i.id !== songId) return i;
      const { form: _omit, ...rest } = i;
      return form == null ? rest : { ...rest, form };
    })
  );
}

/** A song's link was edited (`next`) or removed (null): keep every conti's
 *  playlist choice pointing at it. */
export function renamePlayLink(songId: string, old: string, next: string | null) {
  let changed = false;
  const contis = state.contis.map((c) => ({
    ...c,
    items: c.items.map((i) => {
      if (i.id !== songId || !i.play?.includes(old)) return i;
      changed = true;
      const play = i.play.flatMap((u) => (u === old ? (next ? [next] : []) : [u]));
      if (play.length) return { ...i, play };
      // its only choice is gone: back to the song's own, or the song would
      // stay out of this conti's playlist whatever link is added later
      const { play: _omit, ...rest } = i;
      return rest;
    }),
  }));
  if (changed) commit({ ...state, contis });
}

/** A song's sheet got a new file (`next`: cropped, or its original restored) or
 *  was removed (null): keep it hidden in the contis that hid it. */
export function renameHiddenSheet(songId: string, old: string, next: string | null) {
  let changed = false;
  const contis = state.contis.map((c) => ({
    ...c,
    items: c.items.map((i) => {
      if (i.id !== songId || !i.hideSheets?.includes(old)) return i;
      changed = true;
      return withHidden(i, i.hideSheets.flatMap((x) => (x === old ? (next ? [next] : []) : [x])));
    }),
  }));
  if (changed) commit({ ...state, contis });
}
function withHidden(i: ContiItem, aids: string[]): ContiItem {
  const { hideSheets: _omit, ...rest } = i;
  return aids.length ? { ...rest, hideSheets: aids } : rest;
}

// ---- module-level accessors (cloud sync engine) ----
export function getContiState(): State {
  return state;
}
export function setContiState(next: { contis: Conti[]; activeId: string }) {
  const contis = Array.isArray(next?.contis)
    ? next.contis.map(sanitizeConti).filter((c): c is Conti => !!c)
    : [];
  if (!contis.length) {
    const c: Conti = { id: newId(), name: "콘티 1", items: [] };
    commit({ contis: [c], activeId: c.id });
    return;
  }
  const activeId = contis.some((c) => c.id === next.activeId) ? next.activeId : contis[0].id;
  commit({ contis, activeId });
}
export function subscribeConti(cb: () => void) {
  const l = () => cb();
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useConti() {
  const [s, setS] = useState<State>(state);
  useEffect(() => {
    const l = (x: State) => setS(x);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);

  const cur = active(s);

  // active-conti item ops
  const has = useCallback((id: string) => active().items.some((i) => i.id === id), []);
  const add = useCallback(
    (id: string) => mutateActive((items) => (items.some((i) => i.id === id) ? items : [...items, { id }])),
    []
  );
  const remove = useCallback((id: string) => mutateActive((items) => items.filter((i) => i.id !== id)), []);
  const toggle = useCallback(
    (id: string) =>
      mutateActive((items) =>
        items.some((i) => i.id === id) ? items.filter((i) => i.id !== id) : [...items, { id }]
      ),
    []
  );
  const move = useCallback(
    (id: string, dir: -1 | 1) =>
      mutateActive((items) => {
        const idx = items.findIndex((i) => i.id === id);
        const next = idx + dir;
        if (idx < 0 || next < 0 || next >= items.length) return items;
        const copy = items.slice();
        [copy[idx], copy[next]] = [copy[next], copy[idx]];
        return copy;
      }),
    []
  );
  const setNote = useCallback(
    (id: string, note: string) => mutateActive((items) => items.map((i) => (i.id === id ? { ...i, note } : i))),
    []
  );
  const setKey = useCallback(
    (id: string, key: string | null) =>
      mutateActive((items) =>
        items.map((i) => {
          if (i.id !== id) return i;
          const { key: _omit, ...rest } = i;
          return key ? { ...rest, key } : rest;
        })
      ),
    []
  );
  const setYoutube = useCallback(
    (id: string, url: string | null) =>
      mutateActive((items) =>
        items.map((i) => {
          if (i.id !== id) return i;
          const { youtube: _omit, ...rest } = i;
          const u = url?.trim();
          return u ? { ...rest, youtube: u } : rest;
        })
      ),
    []
  );
  /** this conti's playlist choice for a song (null: back to the song's own) */
  const setPlay = useCallback(
    (id: string, urls: string[] | null) =>
      mutateActive((items) =>
        items.map((i) => {
          if (i.id !== id) return i;
          const { play: _omit, ...rest } = i;
          return urls ? { ...rest, play: urls } : rest;
        })
      ),
    []
  );
  /** which of a song's sheets this conti leaves out */
  const setHideSheets = useCallback(
    (id: string, aids: string[]) =>
      mutateActive((items) => items.map((i) => (i.id === id ? withHidden(i, aids) : i))),
    []
  );
  const addSheet = useCallback(
    (id: string, aid: string) =>
      mutateActive((items) =>
        items.map((i) => (i.id === id ? { ...i, sheets: [...(i.sheets ?? []), aid] } : i))
      ),
    []
  );
  const removeSheet = useCallback(
    (id: string, aid: string) =>
      mutateActive((items) =>
        items.map((i) => {
          if (i.id !== id) return i;
          const sheets = (i.sheets ?? []).filter((x) => x !== aid);
          const { sheets: _omit, sheetTexts: _t, ...rest } = i;
          const tx = { ...(i.sheetTexts ?? {}) };
          delete tx[aid];
          const next: ContiItem = { ...rest };
          if (sheets.length) next.sheets = sheets;
          if (Object.keys(tx).length) next.sheetTexts = tx;
          return next;
        })
      ),
    []
  );
  const setSheetTexts = useCallback(
    (id: string, aid: string, list: SheetText[]) =>
      mutateActive((items) =>
        items.map((i) => {
          if (i.id !== id) return i;
          const tx = { ...(i.sheetTexts ?? {}) };
          if (list.length) tx[aid] = list;
          else delete tx[aid];
          const { sheetTexts: _omit, ...rest } = i;
          return Object.keys(tx).length ? { ...rest, sheetTexts: tx } : rest;
        })
      ),
    []
  );
  const clear = useCallback(() => mutateActive(() => []), []);
  const replace = useCallback((items: ContiItem[]) => mutateActive(() => items.slice()), []);

  // collection ops
  const createConti = useCallback((name?: string) => {
    const c: Conti = { id: newId(), name: name?.trim() || `콘티 ${state.contis.length + 1}`, items: [] };
    commit({ contis: [...state.contis, c], activeId: c.id });
    return c.id;
  }, []);
  const renameConti = useCallback((id: string, name: string) => {
    commit({
      ...state,
      contis: state.contis.map((c) => (c.id === id ? { ...c, name: name.trim() || c.name } : c)),
    });
  }, []);
  /** Reorder the saved contis to the given id order (drag-and-drop commit).
   *  Ids not in the list keep their relative order at the end, so a conti added
   *  on another device mid-drag can't be dropped. */
  const setContiOrder = useCallback((ids: string[]) => {
    const rank = new Map(ids.map((id, i) => [id, i]));
    const contis = state.contis.slice().sort((a, b) => {
      const ra = rank.get(a.id);
      const rb = rank.get(b.id);
      if (ra != null && rb != null) return ra - rb;
      if (ra != null) return -1;
      if (rb != null) return 1;
      return 0;
    });
    if (contis.some((c, i) => c.id !== state.contis[i].id)) commit({ ...state, contis });
  }, []);
  /** Move a saved conti one slot up (-1) or down (+1) in the list. */
  const moveConti = useCallback((id: string, dir: -1 | 1) => {
    const idx = state.contis.findIndex((c) => c.id === id);
    const next = idx + dir;
    if (idx < 0 || next < 0 || next >= state.contis.length) return;
    const contis = state.contis.slice();
    [contis[idx], contis[next]] = [contis[next], contis[idx]];
    commit({ ...state, contis });
  }, []);
  // 묵상노트 — store the meditation memo on the active conti
  const setContiNote = useCallback((note: string) => {
    const a = active();
    commit({ ...state, contis: state.contis.map((c) => (c.id === a.id ? { ...c, note } : c)) });
  }, []);
  const deleteConti = useCallback((id: string) => {
    let contis = state.contis.filter((c) => c.id !== id);
    if (!contis.length) contis = [{ id: newId(), name: "콘티 1", items: [] }];
    const activeId = state.activeId === id ? contis[0].id : state.activeId;
    commit({ contis, activeId });
  }, []);
  const setActive = useCallback((id: string) => {
    if (state.contis.some((c) => c.id === id)) commit({ ...state, activeId: id });
  }, []);

  return {
    contis: s.contis,
    activeId: s.activeId,
    active: cur,
    conti: cur.items,
    contiNote: cur.note ?? "",
    setContiNote,
    has,
    add,
    remove,
    toggle,
    move,
    setNote,
    setKey,
    setYoutube,
    setPlay,
    setHideSheets,
    addSheet,
    removeSheet,
    setSheetTexts,
    clear,
    replace,
    createConti,
    renameConti,
    moveConti,
    setContiOrder,
    deleteConti,
    setActive,
  };
}
