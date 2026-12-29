import { useEffect, useRef, useState } from "react";
import {
  PRESET_COLOR_CHOICES,
  PRESET_ROWS,
  formBoxColors,
  presetColor,
  resetPresetColors,
  setPresetColor,
  subscribePresetColors,
} from "../lib/songForm";
import { formDragCancel, formDragDrop, formDragOver } from "./SongFormBoxes";

/**
 * Quick-insert chips for the song form. Each chip is drawn in the color that
 * preset will have in the text, and a 색 편집 toggle lets the user recolor any
 * of them (tap chip → pick a color).
 *
 * The bar is mounted only while a 송폼 field is being edited, so the edit-mode
 * state lives at module level: a blur that briefly unmounts the bar must not
 * throw the user out of 색 편집 mid-recolor.
 */
let keptEditMode = false;
let keptEditing: string | null = null;
// one stable function (not one per render): the drag that adds it re-renders
// before it ends, and removing a different copy left page scrolling blocked
const noScroll = (e: TouchEvent) => e.preventDefault();

export default function PresetChips({
  onInsert,
  onInsertText,
  selection = "",
  className = "",
  variant = "light",
}: {
  onInsert: (preset: string) => void;
  /** add an empty box the user types into (for anything the presets miss) */
  onInsertText?: () => void;
  /** text currently selected in the song form — colorable like a preset */
  selection?: string;
  className?: string;
  /** "light" = on a white card (conti list), "dark" = on the dark sheet toolbar */
  variant?: "light" | "dark";
}) {
  const [, force] = useState(0);
  const [editing, setEditingState] = useState<string | null>(keptEditing);
  const [editMode, setEditModeState] = useState(keptEditMode);
  const setEditing = (v: string | null) => {
    keptEditing = v;
    setEditingState(v);
  };
  const setEditMode = (v: boolean) => {
    keptEditMode = v;
    setEditModeState(v);
  };
  useEffect(() => subscribePresetColors(() => force((n) => n + 1)), []);

  // ---- drag a chip into the form, so a box can be dropped between two others
  // (a plain tap still just appends it) ----
  const [drag, setDrag] = useState<{
    text: string;
    preset: boolean;
    x: number;
    y: number;
    mouse: boolean;
  } | null>(null);
  const dragRef = useRef<typeof drag>(null);
  dragRef.current = drag;
  const startRef = useRef<{ x: number; y: number; text: string; preset: boolean } | null>(null);
  const holdRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopHold = () => {
    if (holdRef.current) {
      clearTimeout(holdRef.current);
      holdRef.current = null;
    }
  };
  const beginDrag = (x: number, y: number, text: string, preset: boolean, mouse: boolean) => {
    stopHold();
    setDrag({ text, preset, x, y, mouse });
    dragRef.current = { text, preset, x, y, mouse };
    window.addEventListener("touchmove", noScroll, { passive: false });
    formDragOver(x, y);
  };
  const endDrag = () => {
    stopHold();
    startRef.current = null;
    window.removeEventListener("touchmove", noScroll);
    setDrag(null);
    dragRef.current = null;
  };
  useEffect(() => () => {
    stopHold();
    window.removeEventListener("touchmove", noScroll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the finger that may start a drag; a second one landing meanwhile only taps
  const pidRef = useRef<number | null>(null);
  const chipPointerDown = (e: React.PointerEvent, text: string, preset: boolean) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // keep the field's selection/focus: the tap must not blur it
    e.preventDefault();
    if (!e.isPrimary && pidRef.current != null) return;
    stopHold();
    pidRef.current = e.pointerId;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    startRef.current = { x: e.clientX, y: e.clientY, text, preset };
    if (e.pointerType !== "mouse") {
      holdRef.current = setTimeout(() => beginDrag(e.clientX, e.clientY, text, preset, false), 250);
    }
  };
  const chipPointerMove = (e: React.PointerEvent) => {
    if (e.pointerId !== pidRef.current) return;
    const d = dragRef.current;
    if (d) {
      const next = { ...d, x: e.clientX, y: e.clientY };
      dragRef.current = next;
      setDrag(next);
      formDragOver(e.clientX, e.clientY);
      return;
    }
    const s0 = startRef.current;
    if (!s0) return;
    const moved = Math.hypot(e.clientX - s0.x, e.clientY - s0.y);
    if (e.pointerType === "mouse") {
      if (moved > 4) beginDrag(e.clientX, e.clientY, s0.text, s0.preset, true);
    } else if (moved > 10) {
      stopHold(); // a scroll, not a hold
      startRef.current = null;
    }
  };
  /** @returns true when the release was a drag or a swipe (not to count as a tap) */
  const chipPointerUp = (e: React.PointerEvent) => {
    if (e.pointerId !== pidRef.current) return false;
    pidRef.current = null;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    } catch {
      /* already released */
    }
    const d = dragRef.current;
    if (!d) {
      stopHold();
      const swiped = startRef.current == null;
      startRef.current = null;
      return swiped;
    }
    const landed = formDragDrop(d.text, d.preset, e.clientX, e.clientY);
    if (!landed) formDragCancel();
    // a click whose mouse slipped a few pixels is still a click
    const s0 = startRef.current;
    const slipped =
      !landed &&
      d.mouse &&
      e.type === "pointerup" &&
      s0 != null &&
      Math.hypot(e.clientX - s0.x, e.clientY - s0.y) <= 10;
    endDrag();
    return !slipped;
  };

  // a selection in the field is an explicit choice, so it wins over the chip
  // that 색 편집 mode has open (single-line: a form never colors across lines)
  // trimmed but otherwise verbatim: the color is stored under the exact text,
  // so normalizing the spacing here would stop it from matching the form
  const trimmed = selection.trim();
  const sel = trimmed.includes("\n") || trimmed.length > 40 ? "" : trimmed;
  const target = sel || editing;
  const targetLabel = sel ? `「${sel.length > 12 ? sel.slice(0, 12) + "…" : sel}」` : editing;

  const dark = variant === "dark";
  const card = dark
    ? "rounded-2xl bg-white/10 p-2.5 ring-1 ring-white/15"
    : "rounded-2xl bg-slate-50 p-2.5 ring-1 ring-slate-200 dark:bg-slate-800/60 dark:ring-slate-700";
  const plainChip = dark
    ? "bg-white/15 text-white active:bg-white/30"
    : "bg-white text-slate-600 ring-1 ring-slate-200 active:bg-slate-100 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700";
  const muted = dark ? "text-white/60" : "text-slate-400 dark:text-slate-500";
  const action = (on: boolean) =>
    "rounded-full px-2.5 py-1 text-[11px] font-semibold transition " +
    (on
      ? "bg-indigo-600 text-white"
      : dark
      ? "bg-white/15 text-white/80 active:bg-white/25"
      : "bg-white text-slate-500 ring-1 ring-slate-200 active:bg-slate-100 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700");

  return (
    <div className={className} data-preset-bar onDragStart={(e) => e.preventDefault()}>
      <div className={card}>
        {/* what this bar is, and the one switch it has */}
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className={`text-[11px] font-semibold ${muted}`}>
            {editMode ? "박스 색 바꾸기" : "송폼 프리셋"}
          </span>
          <div className="flex items-center gap-1.5">
            {editMode && (
              <button
                onPointerDown={(e) => {
                  e.preventDefault();
                  resetPresetColors();
                  setEditing(null);
                }}
                className={action(false)}
              >
                기본색으로
              </button>
            )}
            <button
              onPointerDown={(e) => {
                e.preventDefault();
                setEditMode(!editMode);
                setEditing(null);
              }}
              className={action(editMode)}
            >
              {editMode ? "완료" : "색 편집"}
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          {PRESET_ROWS.map((row, ri) => (
            // eight to a row, lined up in columns: a wrapping flex row broke
            // into two ragged lines on a phone
            <div key={ri} data-preset-row className="grid grid-cols-8 items-center gap-1.5">
              {/* the typed box opens the first row */}
              {ri === 0 && onInsertText && (
                <button
                  onPointerDown={(e) => chipPointerDown(e, "", false)}
                  onPointerMove={chipPointerMove}
                  onPointerUp={(e) => {
                    if (!chipPointerUp(e)) onInsertText();
                  }}
                  onPointerCancel={chipPointerUp}
                  style={{ touchAction: "pan-y" }}
                  className={`w-full min-w-0 whitespace-nowrap rounded-lg border border-dashed px-1 py-1.5 text-[10px] font-bold leading-4 ${
                    dark
                      ? "border-white/40 text-white/80"
                      : "border-slate-300 text-slate-500 dark:border-slate-600 dark:text-slate-400"
                  }`}
                >
                  ＋글자
                </button>
              )}
              {row.map((p) => {
                const c = presetColor(p);
                const box = c ? formBoxColors(c) : null;
                return (
                  <button
                    key={p}
                    // pointerDown + preventDefault keeps the field focused so the
                    // preset lands where it should; in edit mode we open the palette
                    onPointerDown={(e) => {
                      if (editMode) {
                        e.preventDefault();
                        setEditing(editing === p ? null : p);
                        return;
                      }
                      chipPointerDown(e, p, true);
                    }}
                    onPointerMove={chipPointerMove}
                    onPointerUp={(e) => {
                      if (editMode) return;
                      // a drag already put the box where it was dropped
                      if (!chipPointerUp(e)) onInsert(p);
                    }}
                    onPointerCancel={(e) => {
                      if (!editMode) chipPointerUp(e);
                    }}
                    className={`w-full min-w-0 rounded-lg px-1 py-1.5 text-xs font-bold leading-4 transition ${
                      box ? "" : plainChip
                    } ${
                      editing === p
                        ? "ring-2 ring-indigo-500"
                        : editMode
                        ? "ring-1 ring-indigo-300"
                        : ""
                    }`}
                    style={{
                      touchAction: "pan-y",
                      ...(box ? { background: box.bg, color: box.fg, border: `1px solid ${box.border}` } : {}),
                    }}
                  >
                    {p}
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        {/* Color palette: colors the box picked in 색 편집 mode, or whichever box
            is selected in the form. */}
        {(target || editMode) && (
          <div
            className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5 border-t pt-2.5"
            style={{ borderColor: dark ? "rgba(255,255,255,.15)" : "#e2e8f0" }}
          >
            <span className={`text-[11px] font-semibold ${muted}`}>
              {target ? `${targetLabel} 색` : "색을 바꿀 박스를 누르세요"}
            </span>
            {target &&
              PRESET_COLOR_CHOICES.map((c) => (
                <button
                  key={c || "none"}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    setPresetColor(target, c);
                  }}
                  aria-label={c || "색 없음"}
                  className={
                    "h-7 w-7 rounded-full border text-[10px] font-bold transition " +
                    (presetColor(target) === c
                      ? "border-white ring-2 ring-indigo-500"
                      : dark
                      ? "border-white/40"
                      : "border-slate-300")
                  }
                  style={c ? { background: c } : undefined}
                >
                  {c ? "" : "×"}
                </button>
              ))}
          </div>
        )}

        {!editMode && (
          <p className={`mt-2 text-center text-[11px] ${muted}`}>
            누른 박스 옆에 추가 · 끌어서 원하는 자리에
          </p>
        )}
      </div>

      {drag && (
        <span
          aria-hidden
          style={{
            position: "fixed",
            left: drag.x,
            top: drag.y,
            // above a finger, which would cover it; beside a mouse pointer, so
            // the pointer itself is what aims and the drop line stays in view
            transform: drag.mouse ? "translate(10px, 12px)" : "translate(-50%, -140%)",
            pointerEvents: "none",
            zIndex: 70,
            ...(drag.preset && presetColor(drag.text)
              ? (() => {
                  const c = formBoxColors(presetColor(drag.text));
                  return { background: c.bg, color: c.fg, border: `1px solid ${c.border}` };
                })()
              : { background: "#f1f5f9", color: "#475569", border: "1px dashed #94a3b8" }),
          }}
          className="rounded-md px-1.5 py-0.5 text-xs font-bold leading-6 shadow-lg"
        >
          {drag.text || "글자"}
        </span>
      )}
    </div>
  );
}
