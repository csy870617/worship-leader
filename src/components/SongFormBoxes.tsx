import { useEffect, useMemo, useRef, useState } from "react";
import {
  type FormItem,
  MAX_REPEAT,
  NEUTRAL_BOX,
  formBoxColors,
  itemColor,
  parseForm,
  serializeForm,
  splitRepeat,
  subscribePresetColors,
  withRepeat,
} from "../lib/songForm";
import { afterPress } from "../lib/press";

/**
 * 송폼 editor: the form is a row of boxes, not a line of text.
 *
 * - a preset box (V1, C, Int4 …) carries a fixed label — it can be moved or
 *   removed, never retyped
 * - a text box is the "빈 박스": whatever the user types for something the
 *   presets don't cover
 * - boxes are reordered by dragging (mouse: press and move; touch: press and
 *   hold, then move)
 *
 * The whole form still travels as one string (see lib/songForm), so sync, the
 * PDF export and every form written before boxes existed keep working.
 */

// The chip bar lives outside this component, so the field that was last
// touched registers itself here and receives the chips' taps.
type Ctl = {
  insert: (text: string, preset: boolean) => void;
  /** a chip is being dragged over the page: mark where it would land */
  hover: (x: number, y: number) => boolean;
  /** let go of a dragged chip; true when it landed in the form */
  drop: (text: string, preset: boolean, x: number, y: number) => boolean;
  cancelHover: () => void;
};
let activeCtl: Ctl | null = null;
/** Add a box at the end of the song form the user is editing (a chip tap). */
export function insertFormBox(text: string, preset = true) {
  activeCtl?.insert(text, preset);
  return activeCtl != null;
}
/** Chip dragging: show where the box would go, and put it there on release. */
export function formDragOver(x: number, y: number) {
  return activeCtl?.hover(x, y) ?? false;
}
export function formDragDrop(text: string, preset: boolean, x: number, y: number) {
  return activeCtl?.drop(text, preset, x, y) ?? false;
}
export function formDragCancel() {
  activeCtl?.cancelHover();
}

// block page scrolling while a box is being dragged
const preventScroll = (e: TouchEvent) => e.preventDefault();

/** how close two taps on one box must be to count as a double tap */
const DOUBLE_TAP_MS = 400;

/** anything but a text box with nothing typed in it */
const filled = (it: FormItem) => it.preset || !!it.text.trim();

export default function SongFormBoxes({
  value,
  onChange,
  onFocus,
  onBlur,
  onSelect,
  placeholder = "송폼 입력",
  variant = "light",
  size = "sm",
  className = "",
  scope = "",
}: {
  value: string;
  onChange: (v: string) => void;
  /** the field became the one the chip bar types into */
  onFocus?: () => void;
  onBlur?: () => void;
  /** text of the selected box, so the bar can offer a color for it ("" = none) */
  onSelect?: (selected: string) => void;
  placeholder?: string;
  variant?: "light" | "dark";
  /** "lg" = the roomier song form on the 콘티보기 page */
  size?: "sm" | "lg";
  className?: string;
  /** which stored form this is showing. When it changes (this conti's own ↔ the
   *  song's), undo starts over: it must not write one form into the other. */
  scope?: string;
}) {
  const [, force] = useState(0);
  useEffect(() => subscribePresetColors(() => force((n) => n + 1)), []);

  const items = useMemo(() => parseForm(value), [value]);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const [sel, setSel] = useState<string | null>(null);
  const selRef = useRef<string | null>(null);
  selRef.current = sel;
  // Where the next chip lands: beside the box last tapped, on the side it was
  // tapped. Shown as a thin bar, so "맨 앞" is reachable by tapping the left
  // half of the first box. No caret (null) = at the end.
  const [caret, setCaret] = useState<{ id: string; side: "before" | "after" } | null>(null);
  const caretRef = useRef<typeof caret>(null);
  caretRef.current = caret;
  // Box being typed into. What a box *is* isn't stored — it is read back from
  // its text — so a 빈 박스 holding "Tag" would turn into the Tag preset box
  // mid-word and take the caret with it. While a box is being typed in it stays
  // a text box whatever it says, so "Tag2" can be finished.
  const [typingId, setTypingId] = useState<string | null>(null);
  const typingIdRef = useRef<string | null>(null);
  typingIdRef.current = typingId;
  // last tap on a box, for pairing two of them into a double tap
  const lastTapRef = useRef<{ id: string; t: number } | null>(null);
  const [dropAt, setDropAt] = useState<{ at: number; x: number; y: number; h: number } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [order, setOrder] = useState<FormItem[] | null>(null);
  const dragIdRef = useRef<string | null>(null);
  const orderRef = useRef<FormItem[] | null>(null);
  const lpTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lpStart = useRef<{ x: number; y: number; id: string } | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const focusIdRef = useRef<string | null>(null); // text box to focus after a re-render

  const myCtl = useRef<Ctl | null>(null);
  const outsideRef = useRef<{
    down: (e: PointerEvent) => void;
    up: (e: PointerEvent) => void;
    cancel: () => void;
  } | null>(null);
  const onBlurRef = useRef(onBlur);
  onBlurRef.current = onBlur;

  // ---- undo / redo (⌘Z, ⇧⌘Z / Ctrl+Y) ----
  // Every change goes through commit(), so the value before it is all the undo
  // stack needs. Typing is coalesced: a burst of keystrokes is one step.
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const undoRef = useRef<string[]>([]);
  const redoRef = useRef<string[]>([]);
  const lastPush = useRef({ at: 0, typing: false });
  useEffect(() => {
    undoRef.current = [];
    redoRef.current = [];
    lastPush.current = { at: 0, typing: false };
  }, [scope]);

  const commit = (next: FormItem[], typing = false) => {
    const now = Date.now();
    const coalesce = typing && lastPush.current.typing && now - lastPush.current.at < 700;
    if (!coalesce) undoRef.current = [...undoRef.current.slice(-49), valueRef.current];
    lastPush.current = { at: now, typing };
    redoRef.current = [];
    // through the ref: the chips call this from the render the field was tapped
    // in, and where the form is stored may have been switched since (scope)
    onChangeRef.current(serializeForm(next));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      const redo = (k === "z" && e.shiftKey) || (k === "y" && !e.shiftKey);
      const undo = k === "z" && !e.shiftKey;
      if (!undo && !redo) return;
      // only the field the user last worked in answers
      if (activeCtl !== myCtl.current) return;
      // …and not while the user types in some other field (묵상노트, 메모, a
      // link): that field's own undo must work, not silently undo this form
      const tgt = e.target as HTMLElement | null;
      if (
        tgt &&
        (tgt.tagName === "INPUT" || tgt.tagName === "TEXTAREA" || tgt.isContentEditable) &&
        !rowRef.current?.contains(tgt)
      )
        return;
      // while the sheet editor is open, ⌘Z undoes what was drawn or typed on
      // the sheet — unless this very form is the one inside that editor
      const sheetEditor = document.querySelector("[data-sheet-editor]");
      if (sheetEditor && !sheetEditor.contains(rowRef.current)) return;
      const from = redo ? redoRef.current : undoRef.current;
      const to = redo ? undoRef.current : redoRef.current;
      // a step that only differs by a still-blank box is no step of its own
      const now = serializeForm(itemsRef.current.filter(filled));
      let next: FormItem[];
      let v: string;
      do {
        const popped = from.pop();
        if (popped == null) return;
        next = parseForm(popped).filter(filled);
        v = serializeForm(next);
      } while (v === now);
      e.preventDefault();
      e.stopPropagation();
      to.push(valueRef.current);
      lastPush.current = { at: 0, typing: false };
      // typing goes on only if the same box is still there to type in
      const ti = typingIdRef.current;
      if (ti != null && (next.length !== itemsRef.current.length || next[Number(ti.slice(1))]?.preset !== false))
        stopTyping();
      setSel(null);
      setCaret(null); // positional id — may name a different box after undo
      onSelectRef.current?.("");
      onChangeRef.current(v);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  /** End typing without the blur tidying up blank boxes: the caller is about to
   *  store the boxes itself, and ids (positions) must not shift under it. */
  const quietBlur = useRef(false);
  const stopTyping = () => {
    quietBlur.current = true;
    (document.activeElement as HTMLElement | null)?.blur?.();
    quietBlur.current = false;
    typingIdRef.current = null;
    setTypingId(null);
  };
  // Box ids are positions, so a box added in front of the one being typed in
  // would take over its <input> — the next keystrokes would rewrite the new box.
  // Typing ends first instead.
  const endTypingIfShifted = (at: number) => {
    const ti = typingIdRef.current;
    if (ti == null || at > Number(ti.slice(1))) return;
    stopTyping();
  };
  /** Put a new box at `at` (a chip tapped or dropped, or ＋글자). */
  const place = (at: number, text: string, preset: boolean) => {
    let cur = itemsRef.current;
    const ti = typingIdRef.current;
    const t = ti == null ? -1 : Number(ti.slice(1));
    // typing moves on to the new box, or would be shifted by it
    if (t >= 0 && (!preset || at <= t)) {
      stopTyping();
      // a box left blank is abandoned
      if (cur[t] && !filled(cur[t])) {
        cur = cur.filter((_, i) => i !== t);
        if (t < at) at--;
      }
    }
    const next = [...cur.slice(0, at), { id: "new", text, preset }, ...cur.slice(at)];
    // keep the caret on a freshly added text box so it can be typed into,
    // and leave the insertion point right after it so the next chip
    // continues the row instead of jumping to the end
    focusIdRef.current = preset ? null : `b${at}`;
    setCaret({ id: `b${at}`, side: "after" });
    setSel(null);
    onSelectRef.current?.("");
    if (serializeForm(next) !== valueRef.current) commit(next);
    else force((n) => n + 1); // the same blank box again: just back to typing in it
  };
  /** Take out boxes left blank, keeping the selection on the boxes it was on. */
  const sweepBlanks = () => {
    if (dragIdRef.current) return; // the drag tidies up when it ends
    const cur = itemsRef.current;
    const next = cur.filter((it) => filled(it) || it.id === typingIdRef.current);
    if (next.length === cur.length) return;
    const moved = (id: string) => {
      const i = next.findIndex((it) => it.id === id);
      return i < 0 ? null : `b${i}`;
    };
    setSel((s) => s && moved(s));
    setCaret((c) => {
      const id = c && moved(c.id);
      return id ? { id, side: c!.side } : null;
    });
    if (typingIdRef.current) {
      typingIdRef.current = moved(typingIdRef.current);
      setTypingId(typingIdRef.current);
      focusIdRef.current = typingIdRef.current;
    }
    const last = lastTapRef.current;
    const lastId = last && moved(last.id);
    lastTapRef.current = lastId ? { ...last!, id: lastId } : null;
    commit(next);
  };
  const activate = () => {
    const ctl: Ctl = {
      hover: () => false,
      drop: () => false,
      cancelHover: () => {},
      insert: (text: string, preset: boolean) => {
        // read the insertion point from a ref: this closure is built on
        // pointerdown, before the tap's own selection has been applied
        const cur = itemsRef.current;
        const c = caretRef.current;
        const i = c ? cur.findIndex((it) => it.id === c.id) : -1;
        const at = i < 0 ? cur.length : c!.side === "after" ? i + 1 : i;
        place(at, text, preset);
      },
    };
    ctl.hover = (x, y) => {
      const slot = chipSlot(x, y);
      setDropAt((was) => (was && slot && was.at === slot.at && was.x === slot.x && was.y === slot.y ? was : slot));
      return slot != null;
    };
    ctl.drop = (text, preset, x, y) => {
      const at = chipSlot(x, y)?.at;
      setDropAt(null);
      if (at == null) return false;
      place(at, text, preset);
      return true;
    };
    ctl.cancelHover = () => setDropAt(null);
    myCtl.current = ctl;
    activeCtl = ctl;
    // the bar belongs to whichever field was last touched; a tap anywhere else
    // lets the parent put it away (the bar itself cancels that on its own).
    // Only a tap, though: every touch scroll starts with a pointerdown too, and
    // putting the bar away right then made it — drawn below the song list —
    // impossible to scroll to.
    if (!outsideRef.current) {
      let start: { x: number; y: number } | null = null;
      const down = (e: PointerEvent) => {
        start = null;
        const t = e.target as Element | null;
        if (rowRef.current?.contains(t as Node)) return;
        // the preset bar is this field's own toolbar: tapping it keeps the
        // selection (that's where the color palette and the chips act on it)
        if (t?.closest?.("[data-preset-bar], [data-form-scope]")) return;
        start = { x: e.clientX, y: e.clientY };
      };
      const up = (e: PointerEvent) => {
        const s = start;
        start = null;
        if (!s || Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) return;
        setSel(null);
        setCaret(null);
        setDropAt(null);
        onSelectRef.current?.("");
        // the tap landed on another 송폼 field, which has taken the bar over
        if (activeCtl === myCtl.current) onBlurRef.current?.();
      };
      // the browser took the touch over for scrolling
      const cancel = () => {
        start = null;
      };
      outsideRef.current = { down, up, cancel };
      document.addEventListener("pointerdown", down, true);
      document.addEventListener("pointerup", up, true);
      document.addEventListener("pointercancel", cancel, true);
    }
    onFocus?.();
  };

  // focus a just-inserted text box once it exists in the DOM
  useEffect(() => {
    const id = focusIdRef.current;
    if (!id) return;
    focusIdRef.current = null;
    const el = rowRef.current?.querySelector<HTMLInputElement>(`input[data-box="${id}"]`);
    el?.focus();
  });

  useEffect(
    () => () => {
      window.removeEventListener("touchmove", preventScroll);
      window.removeEventListener("pointermove", onWindowMove);
      window.removeEventListener("pointerup", onWindowUp);
      window.removeEventListener("pointercancel", onWindowUp);
      if (lpTimer.current) clearTimeout(lpTimer.current);
      const o = outsideRef.current;
      if (o) {
        document.removeEventListener("pointerdown", o.down, true);
        document.removeEventListener("pointerup", o.up, true);
        document.removeEventListener("pointercancel", o.cancel, true);
      }
      if (activeCtl && activeCtl === myCtl.current) activeCtl = null;
      // gone mid-typing (another page): a blank box gets no blur to remove it
      const kept = itemsRef.current.filter(filled);
      if (kept.length < itemsRef.current.length) onChangeRef.current(serializeForm(kept));
    },
    []
  );

  // ---- drag to reorder ----
  /** The place in the row that (x, y) points at: how many boxes come before it,
   *  and where the gap is (relative to the row, for the drop line).
   *
   *  Counted by whole lines, then by box centers along the line — not by the
   *  nearest box, whose answer flips back and forth beside a wide one. `skip` is
   *  the box being moved: it holds its line open but isn't counted, so moving
   *  it doesn't change the answer. */
  const slotFromPoint = (x: number, y: number, skip?: string) => {
    const row = rowRef.current;
    if (!row) return null;
    const rr = row.getBoundingClientRect();
    const lines: { top: number; bottom: number; boxes: DOMRect[]; before: number }[] = [];
    let n = 0;
    row.querySelectorAll<HTMLElement>("[data-boxwrap]").forEach((el) => {
      const r = el.getBoundingClientRect();
      let line = lines[lines.length - 1];
      if (!line || r.top > line.bottom - 4) {
        line = { top: r.top, bottom: r.bottom, boxes: [], before: n };
        lines.push(line);
      }
      line.bottom = Math.max(line.bottom, r.bottom);
      if (el.dataset.boxwrap === skip) return;
      line.boxes.push(r);
      n++;
    });
    if (!lines.length) return { at: 0, x: 2, y: 1, h: 24 };
    const off = (l: (typeof lines)[number]) => Math.max(l.top - y, y - l.bottom, 0);
    const line = lines.reduce((best, l) => (off(l) < off(best) ? l : best));
    const k = line.boxes.filter((r) => r.left + r.width / 2 < x).length;
    const gap = (parseFloat(getComputedStyle(row).columnGap) || 0) / 2;
    const edge = k > 0 ? line.boxes[k - 1].right + gap : (line.boxes[0]?.left ?? rr.left) - gap;
    return { at: line.before + k, x: edge - rr.left, y: line.top - rr.top, h: line.bottom - line.top };
  };
  /** Where a chip let go at (x, y) would land, or null when that point isn't
   *  over this field — or near it: letting go a little off the row still counts,
   *  except on the chip bar, which is where a drag is taken back to cancel it. */
  const chipSlot = (x: number, y: number) => {
    const rr = rowRef.current?.getBoundingClientRect();
    if (!rr) return null;
    const pad = document.elementFromPoint(x, y)?.closest("[data-preset-bar]") ? 6 : 32;
    if (x < rr.left - pad || x > rr.right + pad || y < rr.top - pad || y > rr.bottom + pad) return null;
    return slotFromPoint(x, y);
  };
  const cancelLP = () => {
    lpStart.current = null;
    if (lpTimer.current) {
      clearTimeout(lpTimer.current);
      lpTimer.current = null;
    }
  };
  // a box is moved by dragging, and the finger/mouse can perfectly well come up
  // somewhere else entirely — so the release is watched on the window, not only
  // on the box the drag started from
  const endDragRef = useRef<() => void>(() => {});
  // the click that follows a mouse drag must not open the box for typing
  const suppressClickRef = useRef(false);
  const beginDrag = (id: string, pointerId: number) => {
    cancelLP();
    // The row takes the pointer over from the box: reordering moves the box in
    // the page, which makes the browser drop the box's own hold on the pointer,
    // and the drag then stopped following as soon as it left the row.
    try {
      rowRef.current?.setPointerCapture?.(pointerId);
    } catch {
      /* already released */
    }
    dragIdRef.current = id;
    // a box being typed in — the blank one ＋글자 just added can be picked up
    // too — lets go of the keyboard for the drag (set after dragIdRef, so its
    // blur doesn't count as abandoning it); endDrag hands the caret back
    if (typingIdRef.current != null) (document.activeElement as HTMLElement | null)?.blur?.();
    orderRef.current = itemsRef.current.slice();
    setDragId(id);
    setOrder(itemsRef.current.slice());
    window.addEventListener("touchmove", preventScroll, { passive: false });
    window.addEventListener("pointermove", onWindowMove);
    window.addEventListener("pointerup", onWindowUp);
    window.addEventListener("pointercancel", onWindowUp);
  };
  // one function for the component's lifetime: a fresh arrow every render meant
  // endDrag / unmount removed a different function than beginDrag added, so
  // each drag left two window listeners behind
  const onWindowUp = useRef(() => endDragRef.current()).current;
  const moveDragRef = useRef<(e: PointerEvent) => void>(() => {});
  const onWindowMove = useRef((e: PointerEvent) => moveDragRef.current(e)).current;
  const endDrag = () => {
    const carried = dragIdRef.current;
    // a blank box whose typing the drag ended is abandoned, as on any blur —
    // except the one carried, which is still to be typed in where it lands
    const next = orderRef.current?.filter((it) => filled(it) || it.id === carried) ?? null;
    dragIdRef.current = null;
    orderRef.current = null;
    setDragId(null);
    setOrder(null);
    window.removeEventListener("touchmove", preventScroll);
    window.removeEventListener("pointermove", onWindowMove);
    window.removeEventListener("pointerup", onWindowUp);
    window.removeEventListener("pointercancel", onWindowUp);
    const cur = itemsRef.current;
    if (next && (next.length !== cur.length || next.some((it, i) => it.id !== cur[i]?.id))) {
      // box ids are positions ("b0", "b1", …), so after a reorder the stored
      // selection / insertion point — and a box being typed in — would name a
      // different box: drop them
      setSel(null);
      setCaret(null);
      onSelectRef.current?.("");
      endTypingIfShifted(0);
      commit(next);
    }
    // the carried blank goes straight back to being typed in
    const at = next ? next.findIndex((it) => it.id === carried) : -1;
    if (at >= 0 && !next![at].preset && !next![at].text.trim()) focusIdRef.current = `b${at}`;
  };
  endDragRef.current = () => {
    if (!dragIdRef.current) return;
    suppressClickRef.current = true;
    endDrag();
  };
  moveDragRef.current = (e) => {
    const id = dragIdRef.current;
    const cur = orderRef.current;
    if (!id || !cur) return;
    const to = slotFromPoint(e.clientX, e.clientY, id)?.at;
    const from = cur.findIndex((i) => i.id === id);
    if (to == null || from < 0 || to === from) return;
    const next = cur.slice();
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    orderRef.current = next;
    setOrder(next);
  };
  const onBoxPointerDown = (e: React.PointerEvent, id: string) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    suppressClickRef.current = false;
    cancelLP(); // a second finger replaces the first's hold
    // touch: this may be the start of a scroll — the field becomes the active
    // one on the tap or the hold, not yet
    if (e.pointerType === "mouse") activate();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    lpStart.current = { x: e.clientX, y: e.clientY, id };
    if (e.pointerType !== "mouse") {
      // touch: hold briefly, so a tap still selects and a swipe still scrolls
      const { pointerId } = e;
      lpTimer.current = setTimeout(() => {
        activate();
        beginDrag(id, pointerId);
      }, 250);
    }
  };
  const onBoxPointerMove = (e: React.PointerEvent) => {
    const s = lpStart.current;
    if (dragIdRef.current || !s) return; // under way: onWindowMove follows it
    const moved = Math.hypot(e.clientX - s.x, e.clientY - s.y);
    // mouse: any real movement starts the drag. touch: movement means the
    // user is scrolling, so give up on the hold
    if (e.pointerType === "mouse") {
      if (moved > 4) beginDrag(s.id, e.pointerId);
    } else if (moved > 10) cancelLP();
  };
  const onBoxPointerUp = (e: React.PointerEvent, item: FormItem) => {
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    } catch {
      /* already released */
    }
    const wasDragging = dragIdRef.current != null;
    const pressed = lpStart.current != null;
    cancelLP();
    if (wasDragging) {
      suppressClickRef.current = true;
      endDrag();
      return;
    }
    // a swipe, or a touch the browser took over for scrolling, isn't a tap
    if (!pressed || e.type === "pointercancel") {
      lastTapRef.current = null;
      return;
    }
    if (e.pointerType !== "mouse") activate();
    // which side of the box was tapped — that's where the next chip goes
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const side: "before" | "after" = e.clientX < r.left + r.width / 2 ? "before" : "after";

    // A double click / double tap counts the box up one step — C, Cx2, Cx3 …
    // Past the cap it starts over at one, which is how a count comes back off.
    // (iOS has no dblclick on these, so the two taps are paired here.)
    const now = Date.now();
    const last = lastTapRef.current;
    const isDouble = last != null && last.id === item.id && now - last.t < DOUBLE_TAP_MS;
    // a third tap starts a fresh pair, so three clicks don't count up twice
    lastTapRef.current = isDouble ? null : { id: item.id, t: now };
    if (isDouble && item.preset && typingIdRef.current !== item.id) {
      const { base, times } = splitRepeat(item.text);
      const nextTimes = times >= MAX_REPEAT ? 1 : times + 1;
      const text = withRepeat(base, nextTimes);
      commit(itemsRef.current.map((i) => (i.id === item.id ? { ...i, text } : i)));
      setSel(item.id);
      setCaret({ id: item.id, side });
      onSelect?.(base);
      return;
    }
    // a single tap only picks the box out (and marks where a chip would land)
    setSel(item.id);
    setCaret({ id: item.id, side });
    // color edits act on the preset itself, not on "Cx2"
    onSelect?.(item.preset ? splitRepeat(item.text).base : item.text);
  };

  const removeItem = (id: string) => {
    const next = itemsRef.current.filter((i) => i.id !== id);
    setSel(null);
    setCaret(null);
    onSelect?.("");
    commit(next);
  };
  const setText = (id: string, text: string) => {
    commit(itemsRef.current.map((i) => (i.id === id ? { ...i, text, preset: false } : i)), true);
  };

  const shown = order ?? items;
  const dark = variant === "dark";
  const textSize = size === "lg" ? "text-base" : "text-xs";

  return (
    <div
      ref={rowRef}
      onPointerDown={(e) => {
        // tapping the empty part of the field just activates it
        if (e.target === e.currentTarget) {
          activate();
          setSel(null);
          // no insertion point = the next chip goes at the end
          setCaret(null);
          onSelect?.("");
        }
      }}
      onPointerMove={onBoxPointerMove}
      // with text on the page selected, the browser would start dragging that
      // text instead and cancel ours
      onDragStart={(e) => e.preventDefault()}
      className={`relative flex min-h-[26px] w-full flex-wrap items-center ${
        size === "lg" ? "gap-x-2.5 gap-y-1.5" : "gap-x-2 gap-y-1"
      } ${dragId ? "cursor-grabbing" : ""} ${className}`}
    >
      {shown.length === 0 && (
        <span
          onPointerDown={activate}
          className={`${textSize} ${dark ? "text-white/40" : "text-slate-400 dark:text-slate-600"}`}
        >
          {placeholder}
        </span>
      )}
      {dropAt && <DropMark x={dropAt.x} y={dropAt.y} h={dropAt.h} />}
      {shown.map((item) => {
        const color = itemColor(item);
        const box = color ? formBoxColors(color) : null;
        const selected = sel === item.id;
        // the insertion point itself isn't drawn — the box's own highlight is
        // enough — but a chip being dragged over the field shows where it would
        // land (DropMark)
        return (
          <span
            key={item.id}
            data-boxwrap={item.id}
            onPointerDown={(e) => onBoxPointerDown(e, item.id)}
            onPointerMove={onBoxPointerMove}
            onPointerUp={(e) => onBoxPointerUp(e, item)}
            onPointerCancel={(e) => onBoxPointerUp(e, item)}
            onClick={(e) => {
              // a text box opens for typing on a tap: until then its input lets
              // presses through to the box (see AutoInput), so it can be dragged
              if (item.preset || suppressClickRef.current || typingIdRef.current === item.id) return;
              if ((e.target as HTMLElement).closest("[data-box-del]")) return; // its × (delete)
              const el = (e.currentTarget as HTMLElement).querySelector<HTMLInputElement>("input[data-box]");
              if (!el) return;
              el.focus();
              el.setSelectionRange(el.value.length, el.value.length);
            }}
            style={{
              touchAction: "pan-y",
              ...(box
                ? { background: box.bg, color: box.fg, border: `1px solid ${box.border}` }
                : dark
                ? { background: "rgba(255,255,255,.14)", color: "#fff", border: "1px solid rgba(255,255,255,.25)" }
                : { background: NEUTRAL_BOX.bg, color: NEUTRAL_BOX.fg, border: `1px solid ${NEUTRAL_BOX.border}` }),
            }}
            className={
              `inline-flex cursor-grab select-none items-center gap-1 rounded-md px-1.5 py-0.5 font-bold leading-6 active:cursor-grabbing ${textSize} ` +
              (dragId === item.id ? "opacity-70 shadow-lg ring-2 ring-indigo-400 " : "") +
              (selected ? "ring-2 ring-indigo-400" : "")
            }
          >
            {item.preset && typingId !== item.id ? (
              item.text
            ) : (
              <AutoInput
                id={item.id}
                textSize={textSize}
                value={item.text}
                typing={typingId === item.id}
                onChange={(v) => setText(item.id, v)}
                onFocus={() => {
                  activate();
                  setTypingId(item.id);
                  setSel(item.id);
                  setCaret({ id: item.id, side: "after" });
                  onSelect?.(item.text);
                }}
                onBlur={() => {
                  setTypingId((id) => (id === item.id ? null : id));
                  // an abandoned empty box removes itself — not one let go of
                  // for a drag (it's being carried; endDrag tidies up the rest)
                  if (quietBlur.current || dragIdRef.current || item.text.trim()) return;
                  typingIdRef.current = null;
                  afterPress(() => rowRef.current && sweepBlanks());
                }}
              />
            )}
            {selected && (
              // Not a <button>: on a touch screen the browser aims a tap that
              // lands *near* a small button at the button, so tapping the box
              // itself again (or the second tap of a double tap) deleted it
              <span
                role="button"
                data-box-del
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  removeItem(item.id);
                }}
                aria-label={`${item.text || "빈 박스"} 삭제`}
                className="-mr-0.5 opacity-60"
              >
                <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                </svg>
              </span>
            )}
          </span>
        );
      })}
    </div>
  );

}

/** Where a dragged chip would land. Laid over the gap, taking no room of its
 *  own: the boxes must not shift about while one is being aimed between them. */
function DropMark({ x, y, h }: { x: number; y: number; h: number }) {
  return (
    <span
      aria-hidden
      data-drop-mark
      style={{ left: x - 1.5, top: y - 1, height: h + 2 }}
      className="pointer-events-none absolute z-10 w-[3px] rounded-full bg-indigo-500"
    />
  );
}


/** An input that is exactly as wide as what it holds: a hidden copy of the text
 *  sets the width, and the real input is laid over it. (Leaving the input in
 *  flow doesn't work — a text input reserves a couple of characters' width on
 *  its own, so every typed box came out the same size whatever was in it.) */
function AutoInput({
  id,
  textSize,
  value,
  typing,
  onChange,
  onFocus,
  onBlur,
}: {
  id: string;
  textSize: string;
  value: string;
  /** this box is being typed in */
  typing: boolean;
  onChange: (v: string) => void;
  onFocus: () => void;
  onBlur: () => void;
}) {
  return (
    <span className="relative inline-block">
      <span
        aria-hidden
        className={`invisible whitespace-pre px-0.5 font-bold leading-6 ${textSize}`}
      >
        {value || "글자"}
      </span>
      <input
        data-box={id}
        size={1}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={onFocus}
        onBlur={onBlur}
        // Not being typed in, the input lets taps and drags through to its box,
        // so a text box is picked up and moved like any other (a tap then opens
        // it for typing — the box's onClick). While typing, presses stay in the
        // field for the caret — except in a still-blank box: the one ＋글자 just
        // added can be dragged straight to where it belongs.
        style={typing ? undefined : { pointerEvents: "none" }}
        onPointerDown={(e) => {
          if (value) e.stopPropagation();
        }}
        placeholder="글자"
        // the same line box as a preset, so every box in a row is one height
        className={`absolute inset-0 w-full min-w-0 bg-transparent p-0 px-0.5 font-bold leading-6 outline-none placeholder:font-normal placeholder:opacity-60 ${textSize}`}
      />
    </span>
  );
}
