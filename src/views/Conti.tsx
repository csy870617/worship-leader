import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useSongs } from "../lib/catalog";
import { setContiForm, useConti, type Conti as ContiList, type ContiItem } from "../lib/useConti";
import { useHistory, daysSince } from "../lib/useHistory";
import { decodeConti, youtubePlaylistUrl, copyText, openYouTube } from "../lib/share";
import { deleteDriveFile, driveEnabled, prepareSharedFileId, sharedFileLink, takeSharedFileId, uploadSharedFile } from "../lib/drive";
import { onAuth } from "../lib/firebase";
import { buildContiPdf, downloadContiFile } from "../lib/contiPdf";
import { chosenKeys, contiForm, contiSheets, setSongMemo, setSongNote, playlistLinks, useSongAttach, withSongKeys } from "../lib/songAttach";
import { useBackDismiss } from "../lib/backStack";
import { KeyBadge } from "../components/Badges";
import SongAttachEditor from "../components/SongAttach";
import SongFormBoxes, { insertFormBox } from "../components/SongFormBoxes";
import FormScopeButton from "../components/FormScopeButton";
import PresetChips from "../components/PresetChips";
import { presetInsertText } from "../lib/songForm";
import ContiView from "../components/ContiView";

// a computer (not a phone/tablet): there the share sends the setlist message,
// not the PDF file. iPadOS reports itself as a Mac, so touch points tell it apart.
const isDesktop = () =>
  !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1);

// block page scrolling while a row is being dragged (added/removed on demand)
const preventScroll = (e: TouchEvent) => e.preventDefault();

// remember the 묵상노트 textarea's user-resized height across visits (device-local)
const NOTE_HEIGHT_KEY = "wl.contiNoteHeight";

// 콘티 순서 변경: ten rows' worth of height (a row plus the gap under it), so an
// eleventh conti scrolls instead of stretching the sheet down the screen
// (a sliver of the eleventh row stays in view, so it is obvious there is more)
const CONTI_ROW_H = 49 + 6;
const CONTI_ROWS_MAX = CONTI_ROW_H * 10 + 14;

/** Where the most recently made conti sits. New ones go to the end but can be
 *  dragged anywhere, so it's read from the creation time in the id ("c_" +
 *  base-36 time + random); with none readable, the last one. */
function newestContiIndex(contis: { id: string }[]): number {
  let best = contis.length - 1;
  let bestAt = -1;
  contis.forEach((c, i) => {
    const m = /^c_([0-9a-z]{8})[0-9a-z]{0,3}$/.exec(c.id);
    const at = m ? parseInt(m[1], 36) : -1;
    if (at > bestAt) {
      best = i;
      bestAt = at;
    }
  });
  return best;
}


/** Where a row dragged to height `y` goes: how many of the others lie above it.
 *  (Counting the dragged row too put it one place further down.) */
function rowsAbove(list: HTMLElement | null, y: number, dragged: number): number {
  return Array.from(list?.children ?? []).filter((li, i) => {
    const r = li.getBoundingClientRect();
    return i !== dragged && r.top + r.height / 2 < y;
  }).length;
}

export default function Conti() {
  const navigate = useNavigate();
  const {
    conti, remove, setKey, setPlay, setHideSheets, clear, replace,
    contis, activeId, active, createConti, renameConti, setContiOrder, deleteConti, setActive,
    contiNote, setContiNote,
  } = useConti();
  const attach = useSongAttach();
  const { songById } = useSongs();
  const { markUsed, lastUsed, clearUsed } = useHistory();
  const [params, setParams] = useSearchParams();
  const [toast, setToast] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [pdfBusy, setPdfBusy] = useState(false);
  // which step of the 콘티 공유 flow is running, so the button can show a
  // persistent "working…" state through the slow Drive upload (never frozen)
  const [shareStage, setShareStage] = useState<null | "pdf" | "drive">(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [shareReady, setShareReady] = useState<File | null>(null);
  const [shareErr, setShareErr] = useState<string | null>(null);
  const [driveLink, setDriveLink] = useState<string | null>(null);
  // after the PDF goes out: offer the song list as its own message, because
  // KakaoTalk (and other chat apps) drop the text when a file is attached
  const [listPrompt, setListPrompt] = useState<string | null>(null);
  const [showView, setShowView] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [memoFocused, setMemoFocused] = useState(false);
  const [formRow, setFormRow] = useState<string | null>(null); // the song whose 송폼 that is
  // text selected in a 송폼 field — the preset bar offers to color it
  const [formSel, setFormSel] = useState("");
  const [reorderContis, setReorderContis] = useState(false);

  // back button / navigation dismisses any open popup instead of leaving the page
  useBackDismiss(menuOpen, () => setMenuOpen(false));
  useBackDismiss(confirmClear, () => setConfirmClear(false));
  useBackDismiss(confirmDelete, () => setConfirmDelete(false));
  useBackDismiss(shareReady != null, () => { setShareReady(null); setShareErr(null); });
  useBackDismiss(driveLink != null, () => setDriveLink(null));
  useBackDismiss(listPrompt != null, () => setListPrompt(null));
  useBackDismiss(reorderContis, () => setReorderContis(false));

  // ---- drag-to-reorder + long-press/right-click delete ----
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOrder, setDragOrder] = useState<ContiItem[] | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  useBackDismiss(confirmRemove != null, () => setConfirmRemove(null));
  // these ask about the conti on screen: if another device switches it
  // meanwhile, 확인 would empty, delete or take a song out of a different one
  useEffect(() => {
    setConfirmClear(false);
    setConfirmRemove(null);
    setConfirmDelete(false);
  }, [activeId]);
  // songs deleted from the catalog aren't listed, so they don't count either
  const songCount = (c: ContiList) => c.items.filter((i) => songById.has(i.id)).length;
  const dragIdRef = useRef<string | null>(null);
  const dragOrderRef = useRef<ContiItem[] | null>(null);
  const lpTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lpStart = useRef<{ x: number; y: number } | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);

  // remember the focused 송폼 field so preset chips can insert at its cursor
  const memoElRef = useRef<HTMLTextAreaElement | null>(null);
  const memoSongRef = useRef<string | null>(null);
  const pendingSelRef = useRef<{ el: HTMLTextAreaElement; pos: number } | null>(null);
  // restore the caret after the controlled memo value has updated
  useEffect(() => {
    const p = pendingSelRef.current;
    if (!p) return;
    pendingSelRef.current = null;
    p.el.focus();
    try {
      p.el.setSelectionRange(p.pos, p.pos);
    } catch {
      /* ignore */
    }
  });
  // The preset bar is only mounted while a 송폼 field is being edited. Some
  // browsers blur the field when the bar itself is tapped, which would yank the
  // bar away mid-tap (and out of 색 편집 mode), so the hide is deferred and any
  // touch inside the bar cancels it.
  const presetHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepPresetBar = () => {
    if (presetHideTimer.current) {
      clearTimeout(presetHideTimer.current);
      presetHideTimer.current = null;
    }
  };
  const showPresetBar = () => {
    keepPresetBar();
    setMemoFocused(true);
  };
  const hidePresetBarSoon = (delay = 300) => {
    keepPresetBar();
    presetHideTimer.current = setTimeout(() => {
      presetHideTimer.current = null;
      memoElRef.current = null;
      memoSongRef.current = null;
      setMemoFocused(false);
    }, delay);
  };
  /** A tap inside the bar keeps it up. (It used to also re-focus the old memo
   *  textarea and, failing that, arm a 2.5 s hide — but the 송폼 is boxes now,
   *  that textarea is gone, so the hide fired after every tap on the bar and
   *  closed it mid-edit. The field's own outside-tap blur is what closes it.) */
  const restorePresetFocus = () => {
    keepPresetBar();
  };
  useEffect(() => () => keepPresetBar(), []);

  // ---- drag-to-reorder for the saved-conti list (mouse drag / long-press) ----
  const [cDragId, setCDragId] = useState<string | null>(null);
  const [cOrder, setCOrder] = useState<string[] | null>(null);
  const cDragIdRef = useRef<string | null>(null);
  const cOrderRef = useRef<string[] | null>(null);
  const cListRef = useRef<HTMLUListElement>(null);
  // open the sheet on the newest conti (it used to open at the oldest ones, with
  // the one just made out of sight below)
  useLayoutEffect(() => {
    const list = cListRef.current;
    if (!reorderContis || !list) return;
    const row = list.children[newestContiIndex(contis)] as HTMLElement | undefined;
    if (!row) return;
    const l = list.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    list.scrollTop += r.top - l.top - (l.height - r.height) / 2;
    // only when it opens: a sync or a drag meanwhile must not move the list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reorderContis]);
  const cLpTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cLpStart = useRef<{ x: number; y: number } | null>(null);
  const cCancelLP = () => {
    cLpStart.current = null;
    if (cLpTimer.current) {
      clearTimeout(cLpTimer.current);
      cLpTimer.current = null;
    }
  };
  /** Move the dragged conti to wherever the pointer is now. */
  const cReorderTo = (y: number) => {
    const order = cOrderRef.current;
    if (!order || !cDragIdRef.current) return;
    const from = order.indexOf(cDragIdRef.current);
    const to = rowsAbove(cListRef.current, y, from);
    if (from < 0 || to === from) return;
    const next = order.slice();
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    cOrderRef.current = next;
    setCOrder(next);
  };
  // when the list scrolls, a conti has to be draggable past its edges: hold the
  // dragged row near the top or bottom and the list keeps scrolling by itself
  const cPointerY = useRef(0);
  const cAutoRaf = useRef<number | null>(null);
  // a mouse press starts the drag at once, so a plain click on a row near the
  // list's edge used to auto-scroll — and reorder — without any movement
  const cDragStartY = useRef(0);
  const cDragMoved = useRef(false);
  const cAutoScroll = () => {
    const list = cListRef.current;
    if (!cDragIdRef.current || !list) {
      cAutoRaf.current = null;
      return;
    }
    const r = list.getBoundingClientRect();
    const edge = 44;
    const y = cPointerY.current;
    const dy = !cDragMoved.current
      ? 0
      : y < r.top + edge ? -Math.ceil((r.top + edge - y) / 5) - 2
      : y > r.bottom - edge ? Math.ceil((y - (r.bottom - edge)) / 5) + 2
      : 0;
    if (dy) {
      const before = list.scrollTop;
      list.scrollTop += dy;
      if (list.scrollTop !== before) cReorderTo(y);
    }
    cAutoRaf.current = requestAnimationFrame(cAutoScroll);
  };
  // A row loses its pointer capture when React moves its <li> past the next one
  // (dragging down), and then its own move/up handlers never fire — the drag
  // froze, the order was never saved, and page scrolling stayed blocked. So the
  // drag is driven from the window too (stable functions, so they come off again).
  const cDragMoveRef = useRef<(y: number) => void>(() => {});
  const cDragEndRef = useRef<() => void>(() => {});
  const onWinCMove = useRef((e: PointerEvent) => cDragMoveRef.current(e.clientY)).current;
  const onWinCUp = useRef(() => cDragEndRef.current()).current;
  const cBeginDrag = (id: string) => {
    cDragIdRef.current = id;
    const snap = contis.map((c) => c.id);
    cOrderRef.current = snap;
    setCDragId(id);
    setCOrder(snap);
    cDragStartY.current = cPointerY.current;
    cDragMoved.current = false;
    window.addEventListener("touchmove", preventScroll, { passive: false });
    window.addEventListener("pointermove", onWinCMove);
    window.addEventListener("pointerup", onWinCUp);
    window.addEventListener("pointercancel", onWinCUp);
    if (cAutoRaf.current == null) cAutoRaf.current = requestAnimationFrame(cAutoScroll);
  };
  const cEndDrag = () => {
    cCancelLP();
    const order = cOrderRef.current;
    cDragIdRef.current = null;
    cOrderRef.current = null;
    setCDragId(null);
    setCOrder(null);
    window.removeEventListener("touchmove", preventScroll);
    window.removeEventListener("pointermove", onWinCMove);
    window.removeEventListener("pointerup", onWinCUp);
    window.removeEventListener("pointercancel", onWinCUp);
    if (cAutoRaf.current != null) {
      cancelAnimationFrame(cAutoRaf.current);
      cAutoRaf.current = null;
    }
    if (order) setContiOrder(order);
  };
  const cPointerDown = (e: React.PointerEvent, id: string) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    cPointerY.current = e.clientY;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    if (e.pointerType === "mouse") {
      e.preventDefault();
      cBeginDrag(id);
      return;
    }
    // touch: hold briefly so a plain tap/scroll isn't mistaken for a drag
    cCancelLP(); // a second finger replaces the first's hold
    cLpStart.current = { x: e.clientX, y: e.clientY };
    cLpTimer.current = setTimeout(() => {
      cLpStart.current = null;
      cLpTimer.current = null;
      cBeginDrag(id);
    }, 250);
  };
  const cDragTo = (y: number) => {
    cPointerY.current = y;
    if (!cDragIdRef.current) return;
    if (Math.abs(y - cDragStartY.current) > 4) cDragMoved.current = true;
    cReorderTo(y);
  };
  cDragMoveRef.current = cDragTo;
  cDragEndRef.current = () => {
    if (cDragIdRef.current) cEndDrag();
  };
  const cPointerMove = (e: React.PointerEvent) => {
    if (!cDragIdRef.current) {
      cPointerY.current = e.clientY;
      // a real finger move before the hold completes = scrolling, not a drag
      const s = cLpStart.current;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) cCancelLP();
      return;
    }
    cDragTo(e.clientY);
  };
  const cPointerUp = (e: React.PointerEvent) => {
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    } catch {
      /* pointer already released */
    }
    cCancelLP();
    if (cDragIdRef.current) cEndDrag();
  };
  /** The saved contis in the order the drag is previewing (or as stored). */
  const orderedContis = cOrder
    ? cOrder.map((id) => contis.find((c) => c.id === id)).filter((c): c is ContiList => !!c)
    : contis;

  useEffect(() => () => {
    window.removeEventListener("touchmove", preventScroll);
    window.removeEventListener("pointermove", onWinCMove);
    window.removeEventListener("pointerup", onWinCUp);
    window.removeEventListener("pointercancel", onWinCUp);
    window.removeEventListener("pointermove", onWinDragMove);
    window.removeEventListener("pointerup", onWinDragUp);
    window.removeEventListener("pointercancel", onWinDragUp);
    cancelLP();
    cCancelLP();
    if (cAutoRaf.current != null) cancelAnimationFrame(cAutoRaf.current);
  }, []);

  const cancelLP = () => {
    lpStart.current = null;
    if (lpTimer.current) {
      clearTimeout(lpTimer.current);
      lpTimer.current = null;
    }
  };
  // the grip loses its pointer capture when its row's <li> is moved past the
  // next one (dragging down) — same as the conti list above, the drag is also
  // driven from the window so it can't freeze with scrolling blocked
  const dragMoveRef = useRef<(y: number) => void>(() => {});
  const dragEndRef = useRef<() => void>(() => {});
  const onWinDragMove = useRef((e: PointerEvent) => dragMoveRef.current(e.clientY)).current;
  const onWinDragUp = useRef(() => dragEndRef.current()).current;
  // preview the reorder locally during the drag, commit once on drop
  const beginDrag = (id: string) => {
    dragIdRef.current = id;
    // only the rows that are drawn: rowsAbove counts rendered <li>s, and an
    // item whose song no longer exists isn't one of them — keeping it here put
    // every drop one slot off. endDrag re-applies this order to the full conti.
    const snap = conti.filter((it) => songById.has(it.id));
    dragOrderRef.current = snap;
    setDragId(id);
    setDragOrder(snap);
    window.addEventListener("touchmove", preventScroll, { passive: false });
    window.addEventListener("pointermove", onWinDragMove);
    window.addEventListener("pointerup", onWinDragUp);
    window.addEventListener("pointercancel", onWinDragUp);
  };
  const endDrag = () => {
    const order = dragOrderRef.current;
    dragIdRef.current = null;
    dragOrderRef.current = null;
    setDragId(null);
    setDragOrder(null);
    window.removeEventListener("touchmove", preventScroll);
    window.removeEventListener("pointermove", onWinDragMove);
    window.removeEventListener("pointerup", onWinDragUp);
    window.removeEventListener("pointercancel", onWinDragUp);
    if (!order) return;
    // re-apply the drag's ordering to the *current* conti instead of
    // committing the drag-start snapshot verbatim — otherwise a change synced
    // in from another device mid-drag would be silently reverted on drop
    const rank = new Map(order.map((it, i) => [it.id, i]));
    const next = conti.slice().sort((a, b) => {
      const ra = rank.get(a.id);
      const rb = rank.get(b.id);
      if (ra != null && rb != null) return ra - rb;
      if (ra != null) return -1;
      if (rb != null) return 1;
      return 0;
    });
    if (next.some((it, i) => it.id !== conti[i]?.id)) replace(next);
  };
  // drag handle (grip) — starts the reorder immediately, works on touch
  const onHandleDown = (e: React.PointerEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.pointerType === "mouse" && e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    beginDrag(id);
  };
  const onHandleMove = (e: React.PointerEvent) => moveDragTo(e.clientY);
  const moveDragTo = (y: number) => {
    const id = dragIdRef.current;
    const order = dragOrderRef.current;
    if (!id || !order) return;
    const from = order.findIndex((it) => it.id === id);
    const to = rowsAbove(listRef.current, y, from);
    if (from < 0 || to === from) return;
    const next = order.slice();
    const [it] = next.splice(from, 1);
    next.splice(to, 0, it);
    dragOrderRef.current = next;
    setDragOrder(next);
  };
  dragMoveRef.current = moveDragTo;
  dragEndRef.current = () => {
    if (dragIdRef.current) endDrag();
  };
  const onHandleUp = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    if (dragIdRef.current) endDrag();
  };
  // long-press (touch) on the row body = delete intent
  const onRowPointerDown = (e: React.PointerEvent, id: string) => {
    if (e.pointerType === "mouse") return; // mouse uses right-click
    const t = e.target as HTMLElement;
    // a held 송폼 box is starting its own drag (at 250 ms), not asking to
    // remove the song
    if (t.closest("button, input, a, textarea, [data-drag-handle], [data-boxwrap]")) return;
    cancelLP(); // a second finger replaces the first's hold
    lpStart.current = { x: e.clientX, y: e.clientY };
    lpTimer.current = setTimeout(() => setConfirmRemove(id), 500);
  };
  // only a real finger move (not holding-still jitter) cancels the long-press
  const onRowPointerMove = (e: React.PointerEvent) => {
    const s = lpStart.current;
    if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) cancelLP();
  };
  const onRowPointerEnd = () => cancelLP();

  // accordion: opening a song collapses any other expanded one
  const toggleOpen = (id: string) =>
    setOpen((s) => (s.has(id) ? new Set<string>() : new Set([id])));

  const shared = params.get("d");
  const sharedItems = useMemo(() => (shared ? decodeConti(shared) : null), [shared]);

  const displayItems = dragOrder ?? conti;
  const rows = useMemo(
    () =>
      displayItems
        .filter((it) => songById.has(it.id))
        .map((it) => ({ ...withSongKeys(it, songById.get(it.id)!.keys), song: songById.get(it.id)! })),
    [displayItems, songById]
  );

  // apply the 묵상노트 box's saved height on mount (device-local, across visits)
  useEffect(() => {
    const el = noteRef.current;
    if (!el) return;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(NOTE_HEIGHT_KEY);
    } catch {
      /* storage blocked — keep the default height */
    }
    if (saved) el.style.height = saved;
    // re-run once the textarea actually mounts (it's conditional on rows.length,
    // and absent while a shared-link (?d=) banner replaces the page)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.length > 0, !!sharedItems?.length]);

  // drag the corner grip to resize the 묵상노트; the height is saved directly on
  // release (not via a ResizeObserver) so unrelated mobile reflows — the on-screen
  // keyboard, viewport/address-bar changes — can never overwrite the saved value
  const noteResizeRef = useRef<{ y: number; h: number } | null>(null);
  const onNoteHandleDown = (e: React.PointerEvent) => {
    const el = noteRef.current;
    if (!el) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    noteResizeRef.current = { y: e.clientY, h: el.offsetHeight };
  };
  const onNoteHandleMove = (e: React.PointerEvent) => {
    const s = noteResizeRef.current;
    const el = noteRef.current;
    if (!s || !el) return;
    el.style.height = `${Math.max(80, s.h + e.clientY - s.y)}px`;
  };
  const onNoteHandleUp = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    const el = noteRef.current;
    if (noteResizeRef.current && el) {
      try {
        localStorage.setItem(NOTE_HEIGHT_KEY, `${el.offsetHeight}px`);
      } catch {
        /* ignore quota errors — height just won't persist */
      }
    }
    noteResizeRef.current = null;
  };

  const playlistUrl = useMemo(
    // a song deleted from the catalog stays in the conti but isn't shown — or played
    () => youtubePlaylistUrl(conti.filter((c) => songById.has(c.id)).flatMap((c) => playlistLinks(attach[c.id], c.play))),
    [conti, attach, songById]
  );

  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);
  const flash = (m: string) => {
    setToast(m);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 1800);
  };

  const dismissShared = () => {
    const p = new URLSearchParams(params);
    p.delete("d");
    setParams(p, { replace: true });
  };

  // Plain-text setlist shared alongside the PDF: the conti's name, the PDF and
  // playlist links right under it, then every song's title with the YouTube
  // links picked for this conti under it — each its own paragraph, a blank line apart. Works with Web Share
  // text/url, which installed PWAs allow. It's shared without a separate
  // `title`: chat apps put that in front of the text, so the name came out twice.
  const buildShareText = (pdfLink?: string) => {
    // a song deleted from the catalog is still referenced by the conti but not
    // shown on it — leave it out here too (it used to go out as a bare "2.")
    const present = conti.filter((c) => songById.has(c.id));
    const blocks = present.map((c) => {
      const s = songById.get(c.id)!;
      // the links chosen for this conti's playlist, so what's shared matches it
      return [s.title, ...playlistLinks(attach[c.id], c.play)].join("\n");
    });
    const parts = [`${active.name} (${present.length}곡)`];
    if (pdfLink) parts.push(`📄 악보 PDF\n${pdfLink}`);
    if (playlistUrl) parts.push(`▶ 유튜브 재생목록\n${playlistUrl}`);
    return [...parts, ...blocks].join("\n\n");
  };
  const shareText = async () => {
    const text = buildShareText();
    try {
      await navigator.share({ text });
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError") return;
      const ok = await copyText(text);
      flash(ok ? "공유 대신 텍스트를 복사했어요" : "공유에 실패했어요");
    }
  };
  // the message that goes with the uploaded PDF, fixed when the upload starts:
  // switching to another conti meanwhile must not pair its list with this PDF
  const driveShareRef = useRef<((pdfLink: string) => string) | null>(null);
  // PDF-share fallback: upload the PDF to Drive, then offer its link for sharing.
  // Upload runs automatically; the actual share fires from a fresh button tap so
  // the native share sheet reliably opens (a tap after async upload would lose
  // user-activation and only be able to copy).
  const shareViaDrive = async (file: File) => {
    setShareReady(null);
    setShareErr(null);
    driveShareRef.current = buildShareText;
    // the in-progress indication is shown on the share button (shareStage),
    // which stays visible for the whole upload instead of a toast that fades
    try {
      const link = await uploadSharedFile(file, file.name || `${active.name}.pdf`);
      setDriveLink(link);
      // Drive is authorised now: reserve an id so the next share is one tap
      prepareSharedFileId();
    } catch (e) {
      if ((e as Error)?.message === "link_sharing_blocked") {
        flash("드라이브 링크 공유가 제한돼 있어요");
      } else {
        flash("드라이브 업로드 실패 · 드라이브 연결을 확인하세요");
      }
    }
  };
  // keep a Drive file id reserved, so a share can name the PDF's link at once
  useEffect(() => onAuth((u) => { if (u) prepareSharedFileId(); }), []);
  // One-tap Drive share: the message (with the link the PDF *will* have) goes
  // to the share sheet right away, inside the tap — then the PDF is built and
  // uploaded under that reserved id while the sheet is open. (Building and
  // uploading first used up the tap's permission to open the sheet, hence the
  // extra "드라이브 링크 공유" button.)
  const shareNowViaDrive = async (id: string) => {
    const name = active.name;
    const items = conti;
    const text = buildShareText(sharedFileLink(id));
    // the upload runs quietly behind the share sheet: nobody waits on it, so
    // the button shows no "uploading" state (a second share just takes the
    // next reserved id)
    let cancelled = false;
    const shared = (async () => {
      try {
        await navigator.share({ text });
      } catch (e) {
        if ((e as { name?: string })?.name === "AbortError") {
          cancelled = true;
          return;
        }
        // no share sheet (some PC browsers): hand the message over by clipboard
        const ok = await copyText(text);
        flash(ok ? "공유할 글을 복사했어요 · 붙여넣어 보내세요" : "공유에 실패했어요");
      }
    })();
    try {
      const built = await buildContiPdf(name, items, songById);
      if (!built) throw new Error("pdf");
      await uploadSharedFile(built.file, built.file.name || `${name}.pdf`, id);
      await shared;
      if (cancelled) deleteDriveFile(id); // nobody got the link
    } catch (e) {
      await shared;
      if (!cancelled)
        flash(
          (e as Error)?.message === "link_sharing_blocked"
            ? "드라이브 링크 공유가 제한돼 있어요"
            : "PDF를 드라이브에 올리지 못했어요 · 보낸 링크가 열리지 않아요"
        );
    }
  };
  const shareDriveLink = async () => {
    if (!driveLink) return;
    const text = (driveShareRef.current ?? buildShareText)(driveLink);
    try {
      await navigator.share({ text });
      setDriveLink(null);
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError") return;
      const ok = await copyText(text);
      setDriveLink(null);
      flash(ok ? "링크를 복사했어요 · 붙여넣어 공유하세요" : "공유에 실패했어요");
    }
  };

  // shared-link import banner
  if (sharedItems && sharedItems.length) {
    return (
      <div className="px-4 py-6">
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-4 dark:border-indigo-500/30 dark:bg-indigo-500/10">
          <p className="font-semibold text-indigo-700 dark:text-indigo-300">
            공유된 콘티 ({sharedItems.length}곡)
          </p>
          <ul className="mt-2 space-y-1 text-sm text-slate-600 dark:text-slate-300">
            {sharedItems.map((it, i) => (
              <li key={i} className="truncate">
                {i + 1}. {songById.get(it.id)?.title}
                {it.note ? ` — ${it.note}` : ""}
              </li>
            ))}
          </ul>
          <div className="mt-4 flex gap-2">
            <button
              onClick={() => {
                replace(sharedItems);
                dismissShared();
                flash("콘티를 불러왔습니다");
              }}
              className="flex-1 rounded-lg bg-indigo-600 py-2 text-sm font-semibold text-white"
            >
              불러오기 (현재 대체)
            </button>
            <button
              onClick={dismissShared}
              className="rounded-lg bg-white px-4 py-2 text-sm font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300"
            >
              취소
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pb-6">
      {menuOpen && (
        // The header's backdrop-blur makes it the containing block of its fixed
        // children, so the backdrop inside it only covers the header strip — a
        // tap on the list didn't close the menu (and acted on the row instead).
        // This one covers the page; the header (later, same z) stays above it.
        <button
          aria-hidden
          tabIndex={-1}
          onClick={() => setMenuOpen(false)}
          className="fixed inset-0 z-10 cursor-default"
        />
      )}
      {/* setlist picker + manage */}
      <div className="sticky top-14 md:top-0 z-10 flex items-center gap-2 bg-white/95 px-4 pb-2 pt-1 backdrop-blur md:pt-4 dark:bg-slate-900/95">
        <select
          value={activeId}
          onChange={(e) => setActive(e.target.value)}
          aria-label="콘티 선택"
          className="min-w-0 flex-1 rounded-xl border border-transparent bg-slate-100 px-3 py-2.5 text-[15px] font-semibold text-slate-800 outline-none focus-visible:border-indigo-400 dark:bg-slate-800 dark:text-slate-100"
        >
          {contis.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({songCount(c)}곡)
            </option>
          ))}
        </select>
        <button
          onClick={() => {
            const name = prompt("새 콘티 이름", `콘티 ${contis.length + 1}`);
            if (name !== null) {
              createConti(name);
              flash("새 콘티가 생성됐어요");
            }
          }}
          aria-label="새 콘티"
          className="inline-flex shrink-0 items-center justify-center rounded-xl bg-indigo-50 p-2.5 text-indigo-600 active:bg-indigo-100 dark:bg-indigo-400/15 dark:text-indigo-300 dark:active:bg-indigo-400/25"
        >
          <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
          </svg>
        </button>
        <div className="relative shrink-0">
          <button
            onClick={() => setMenuOpen((o) => !o)}
            aria-label="콘티 관리"
            className="rounded-lg p-2 text-slate-500 active:bg-slate-100 dark:text-slate-300 dark:active:bg-slate-800"
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <circle cx="12" cy="5" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="12" cy="19" r="1.6" />
            </svg>
          </button>
          {menuOpen && (
            <>
              <button
                aria-hidden
                tabIndex={-1}
                onClick={() => setMenuOpen(false)}
                className="fixed inset-0 z-10 cursor-default"
              />
              <div className="absolute right-0 z-20 mt-1 w-36 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-800">
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    const name = prompt("콘티 이름 변경", active.name);
                    if (name) renameConti(activeId, name);
                  }}
                  className="block w-full px-4 py-2 text-left text-sm text-slate-700 active:bg-slate-100 dark:text-slate-200 dark:active:bg-slate-700"
                >
                  이름 변경
                </button>
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    markUsed(conti.map((c) => c.id));
                    flash("오늘 사용으로 기록됐어요");
                  }}
                  className="block w-full px-4 py-2 text-left text-sm text-slate-700 active:bg-slate-100 dark:text-slate-200 dark:active:bg-slate-700"
                >
                  사용 완료
                </button>
                {contis.length > 1 && (
                  <button
                    onClick={() => {
                      setMenuOpen(false);
                      setReorderContis(true);
                    }}
                    className="block w-full px-4 py-2 text-left text-sm text-slate-700 active:bg-slate-100 dark:text-slate-200 dark:active:bg-slate-700"
                  >
                    순서 변경
                  </button>
                )}
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    setConfirmClear(true);
                  }}
                  className="block w-full px-4 py-2 text-left text-sm text-rose-500 active:bg-rose-50 dark:active:bg-rose-500/10"
                >
                  비우기
                </button>
                <div className="my-1 border-t border-slate-100 dark:border-slate-700" />
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    setConfirmDelete(true);
                  }}
                  className="block w-full px-4 py-2 text-left text-sm text-rose-500 active:bg-rose-50 dark:active:bg-rose-500/10"
                >
                  삭제
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {rows.length === 0 && (
        <div className="px-6 py-16 text-center">
          <p className="text-sm text-slate-400 dark:text-slate-500">
            이 콘티는 비어 있어요. 찬양목록에서 곡을 담아 보세요.
          </p>
          <Link to="/browse" className="mt-3 inline-block text-sm font-semibold text-indigo-600 dark:text-indigo-400">
            찬양목록 →
          </Link>
        </div>
      )}

      {/* ordered list */}
      <ol ref={listRef} className="divide-y divide-slate-100 px-4 dark:divide-slate-800">
        {rows.map((r, i) => {
          const used = lastUsed(r.id);
          const recentlyUsed = used && daysSince(used) <= 28;
          const att = attach[r.id];
          const youtube = att?.youtube;
          // count only the sheets this conti will actually show
          const sheetCount = contiSheets(att, r).length;
          return (
            <li key={r.id}>
              <div
                onPointerDown={(e) => onRowPointerDown(e, r.id)}
                onPointerMove={onRowPointerMove}
                onPointerUp={onRowPointerEnd}
                onPointerCancel={onRowPointerEnd}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (dragIdRef.current) return; // mid-drag long-press, not a delete
                  if ((e.target as HTMLElement).closest("button, input, textarea, a, [data-drag-handle], [data-boxwrap]")) return;
                  setConfirmRemove(r.id);
                }}
                className={
                  "flex select-none items-center gap-2.5 bg-white py-3.5 dark:bg-slate-900 " +
                  (dragId === r.id ? "rounded-xl opacity-80 ring-2 ring-indigo-400 shadow-lg" : "")
                }
              >
                <span
                  data-drag-handle
                  onPointerDown={(e) => onHandleDown(e, r.id)}
                  onPointerMove={onHandleMove}
                  onPointerUp={onHandleUp}
                  onPointerCancel={onHandleUp}
                  onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
                  style={{ touchAction: "none" }}
                  className="-my-3.5 -ml-1.5 flex w-8 shrink-0 cursor-grab touch-none flex-col items-center justify-center self-stretch text-slate-300 active:cursor-grabbing dark:text-slate-600"
                  title="끌어서 순서 변경"
                >
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                    <circle cx="8" cy="6" r="1.5" /><circle cx="16" cy="6" r="1.5" /><circle cx="8" cy="12" r="1.5" /><circle cx="16" cy="12" r="1.5" /><circle cx="8" cy="18" r="1.5" /><circle cx="16" cy="18" r="1.5" />
                  </svg>
                  <span className="order-first mb-1 text-sm font-bold leading-none text-slate-500 dark:text-slate-400">{i + 1}</span>
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => toggleOpen(r.id)}
                      aria-expanded={open.has(r.id)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      <span className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                        {r.song.title}
                      </span>
                      {!open.has(r.id) && (youtube || sheetCount > 0) && (
                        <span className="flex shrink-0 items-center gap-1 text-slate-400 dark:text-slate-500">
                          {youtube && (
                            <svg className="h-3.5 w-3.5 text-red-500" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                              <path d="M21.6 7.2a2.4 2.4 0 0 0-1.7-1.7C18.4 5.1 12 5.1 12 5.1s-6.4 0-7.9.4A2.4 2.4 0 0 0 2.4 7.2 25 25 0 0 0 2 12a25 25 0 0 0 .4 4.8 2.4 2.4 0 0 0 1.7 1.7c1.5.4 7.9.4 7.9.4s6.4 0 7.9-.4a2.4 2.4 0 0 0 1.7-1.7A25 25 0 0 0 22 12a25 25 0 0 0-.4-4.8ZM10 15V9l5 3-5 3Z" />
                            </svg>
                          )}
                          {sheetCount > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold">
                              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m.75 12 1.5 1.5 3-3m-3.75-15H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" />
                              </svg>
                              {sheetCount}
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                    <span className="flex shrink-0 items-center gap-1">
                      {r.song.keys.length > 1
                        ? r.song.keys.map((k) => {
                            // several keys can be on at once (a song sung in F,
                            // then G): each tap toggles one, kept in the song's
                            // own key order
                            const chosen = chosenKeys(r.key);
                            const on = chosen.includes(k);
                            const toggle = () => {
                              const next = r.song.keys.filter((x) => (x === k ? !on : chosen.includes(x)));
                              setKey(r.id, next.length ? next.join(",") : null);
                            };
                            return (
                            <button
                              key={k}
                              onClick={toggle}
                              aria-pressed={on}
                              title={on ? "선택 해제" : `${k} 키 선택`}
                              className={
                                "min-w-[1.6rem] rounded-md px-1.5 py-0.5 text-xs font-bold " +
                                (on
                                  ? "bg-indigo-600 text-white"
                                  : r.key
                                  ? "bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500"
                                  : "bg-indigo-50 text-indigo-600 dark:bg-indigo-400/15 dark:text-indigo-300")
                              }
                            >
                              {k}
                            </button>
                            );
                          })
                        : r.song.keys.map((k) => <KeyBadge key={k} k={k} />)}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-start gap-2">
                    <SongFormBoxes
                      value={contiForm(att, r)}
                      onChange={(v) => (r.form != null ? setContiForm(r.id, v) : setSongNote(r.id, v))}
                      scope={r.form != null ? activeId : "song"}
                      onFocus={() => {
                        setFormRow(r.id);
                        showPresetBar();
                      }}
                      onBlur={() => hidePresetBarSoon()}
                      onSelect={setFormSel}
                      className="-mx-1 px-1 py-0.5"
                    />
                    {recentlyUsed && (
                      <button
                        onClick={() => clearUsed([r.id])}
                        title="사용 기록 삭제"
                        className="inline-flex shrink-0 items-center gap-1 rounded-md bg-orange-100 py-0.5 pl-1.5 pr-1 text-[10px] font-semibold text-orange-700 dark:bg-orange-500/20 dark:text-orange-300"
                      >
                        {Math.floor(daysSince(used!) / 7) || 0}주 전 사용
                        <svg className="h-2.5 w-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} aria-hidden>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                        </svg>
                      </button>
                    )}
                  </div>
                  <div className="flex items-start gap-2">
                    <ContiMemoField value={att?.memo ?? ""} onChange={(v) => setSongMemo(r.id, v)} />
                    {/* offered while the 송폼 is being edited; stays as a mark once on */}
                    {(r.form != null || (memoFocused && formRow === r.id)) && (
                      <FormScopeButton item={r} songForm={att?.note ?? ""} />
                    )}
                  </div>
                </div>
                <button
                  onClick={() => setConfirmRemove(r.id)}
                  aria-label="콘티에서 삭제"
                  title="콘티에서 삭제"
                  className="-my-3.5 -mr-2 flex w-8 shrink-0 items-center justify-center self-stretch text-slate-300 active:bg-rose-50 active:text-rose-500 dark:text-slate-600 dark:active:bg-rose-500/10"
                >
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              {open.has(r.id) && (
                <>
                  {/* the song's own details (title, keys, tempo, themes), edited
                      here like from 찬양목록; 저장/취소 comes back to the conti */}
                  <button
                    onClick={() => navigate(`/edit/${r.id}`, { state: { from: "conti" } })}
                    className="ml-7 mt-1 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-slate-500 active:bg-slate-100 dark:text-slate-400 dark:active:bg-slate-800"
                  >
                    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
                      <path strokeLinecap="round" strokeLinejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10" />
                    </svg>
                    곡 정보 수정 (제목·코드·템포·주제)
                  </button>
                  <SongAttachEditor
                    songId={r.id}
                    songTitle={r.song.title}
                    play={r.play}
                    onPlayChange={(urls) => setPlay(r.id, urls)}
                    contiPick={{
                      key: r.key,
                      hidden: r.hideSheets ?? [],
                      onChange: (aids) => setHideSheets(r.id, aids),
                    }}
                  />
                </>
              )}
            </li>
          );
        })}
      </ol>

      {/* 송폼 quick-insert presets — only while a 송폼 field is being edited */}
      {memoFocused && (
        <div
          onPointerDownCapture={keepPresetBar}
          onTouchStartCapture={keepPresetBar}
          onPointerUpCapture={restorePresetFocus}
        >
          <PresetChips
            selection={formSel}
            onInsert={(p) => insertFormBox(presetInsertText(p))}
            onInsertText={() => insertFormBox("", false)}
            className="mt-3 px-3"
          />
        </div>
      )}

      {/* 묵상노트 — free-form meditation memo, sits between the song list and actions */}
      {rows.length > 0 && (
        <div className="mt-6 px-4">
          <label
            htmlFor="conti-meditation-note"
            className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-slate-700 dark:text-slate-200"
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.5C10.5 5 8.5 4.5 5.5 4.5v13c3 0 5 .5 6.5 2 1.5-1.5 3.5-2 6.5-2v-13c-3 0-5 .5-6.5 2Zm0 0V19" />
            </svg>
            묵상노트
          </label>
          <div className="relative">
            <textarea
              ref={noteRef}
              id="conti-meditation-note"
              value={contiNote}
              onChange={(e) => setContiNote(e.target.value)}
              rows={6}
              placeholder="오늘의 묵상을 기록하세요"
              className="min-h-32 w-full resize-none rounded-2xl border border-transparent bg-slate-50 px-4 py-3 pb-5 text-sm leading-relaxed text-slate-700 outline-none focus:border-indigo-400 dark:bg-slate-800 dark:text-slate-200"
            />
            {/* corner resize grip at the box's bottom-right, like the PC resize
                handle — works on touch too, where the CSS resize corner doesn't
                (height persists via the ResizeObserver above) */}
            <div
              onPointerDown={onNoteHandleDown}
              onPointerMove={onNoteHandleMove}
              onPointerUp={onNoteHandleUp}
              onPointerCancel={onNoteHandleUp}
              role="separator"
              aria-label="메모 크기 조절"
              style={{ touchAction: "none" }}
              className="absolute bottom-1 right-1 flex h-6 w-6 cursor-ns-resize items-end justify-end p-1 text-slate-400 dark:text-slate-500"
            >
              <svg className="h-3 w-3" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden>
                <path d="M11 5 5 11M11 9l-2 2" />
              </svg>
            </div>
          </div>
        </div>
      )}

      {/* footer: grouped actions */}
      {rows.length > 0 && (
        <div className="mt-4 space-y-2 px-4">
          {/* use now: view + playlist */}
          <div className="flex gap-2">
            <button
              onClick={() => setShowView(true)}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-indigo-600 py-3.5 text-[15px] font-bold text-white active:bg-indigo-700"
            >
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
              </svg>
              콘티보기
            </button>
            {playlistUrl && (
              <a
                href={playlistUrl}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => { e.preventDefault(); openYouTube(playlistUrl); }}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-red-600 py-3.5 text-[15px] font-bold text-white active:bg-red-700"
              >
                <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2 31 31 0 0 0 0 12a31 31 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1A31 31 0 0 0 24 12a31 31 0 0 0-.5-5.8ZM9.6 15.6V8.4l6.3 3.6-6.3 3.6Z" />
                </svg>
                플레이리스트
              </a>
            )}
          </div>

          {/* export: share + download */}
          <div className="flex gap-2">
            <button
              disabled={pdfBusy}
              onClick={async () => {
                setShareReady(null);
                setShareErr(null);
                // PC: share the setlist message (with the PDF as a Drive link)
                // like a phone does, instead of handing over the PDF file.
                // Without Drive there's no link to make — the text goes now.
                if (isDesktop() && !driveEnabled()) {
                  await shareText();
                  return;
                }
                // With Drive, the PDF goes as a link and the share sheet opens now,
                // inside this tap. On a phone too: sharing the PDF file means
                // building it first, which takes long enough that the tap's
                // permission to open the sheet runs out — it then fell back to a
                // "드라이브 링크 공유" popup that needed a second tap
                if (driveEnabled()) {
                  const id = takeSharedFileId();
                  if (id) {
                    await shareNowViaDrive(id);
                    return;
                  }
                  // no id reserved (yet): the slower upload-then-button way below
                }
                setPdfBusy(true);
                setShareStage("pdf");
                try {
                  let built;
                  try {
                    built = await buildContiPdf(active.name, conti, songById);
                  } catch {
                    built = null;
                  }
                  if (!built) {
                    flash("PDF 생성에 실패했어요");
                    return;
                  }
                  // Share the PDF with the setlist text next to it. Not every
                  // platform takes both, so the text-with-file payload is only
                  // used when it says it can; otherwise the file goes alone and
                  // the text still reaches the drive-link / fallback screens.
                  // (on a PC this is skipped: the PDF goes out as a Drive link below)
                  if (!isDesktop()) try {
                    const text = buildShareText();
                    const withText = { files: [built.file], text };
                    if (navigator.canShare?.(withText)) {
                      await navigator.share(withText);
                      setToast(null);
                      setListPrompt(text);
                      return;
                    }
                    if (navigator.canShare?.({ files: [built.file] })) {
                      await navigator.share({ files: [built.file] });
                      setToast(null);
                      setListPrompt(text);
                      return;
                    }
                  } catch (e) {
                    const name = (e as { name?: string })?.name;
                    if (name === "AbortError") return; // user dismissed the share sheet
                    // any other error → fall through to the drive flow
                  }
                  if (driveEnabled()) {
                    // the Drive upload can take a few seconds — switch the button
                    // to a clear "uploading" state so it never looks frozen
                    setShareStage("drive");
                    await shareViaDrive(built.file);
                  } else {
                    // no Drive: show the text-share fallback screen
                    setShareReady(built.file);
                    setShareErr("unsupported");
                  }
                } finally {
                  setPdfBusy(false);
                  setShareStage(null);
                }
              }}
              className="flex-1 rounded-xl bg-slate-100 py-3 text-sm font-semibold text-slate-700 active:bg-slate-200 disabled:opacity-60 dark:bg-slate-800 dark:text-slate-200 dark:active:bg-slate-700"
            >
              {shareStage ? (
                <span className="flex items-center justify-center gap-1.5">
                  <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden>
                    <circle className="opacity-25" cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" />
                    <path className="opacity-90" d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                  </svg>
                  {shareStage === "drive" ? "드라이브에 올리는 중…" : "만드는 중…"}
                </span>
              ) : (
                "콘티 공유"
              )}
            </button>
            <button
              disabled={pdfBusy}
              onClick={async () => {
                setPdfBusy(true);
                flash("PDF를 만드는 중…");
                try {
                  const built = await buildContiPdf(active.name, conti, songById);
                  if (!built) flash("PDF 생성에 실패했어요");
                  else {
                    downloadContiFile(built.file);
                    flash("PDF를 다운로드했어요");
                  }
                } catch {
                  flash("PDF 생성에 실패했어요");
                } finally {
                  setPdfBusy(false);
                }
              }}
              className="flex-1 rounded-xl bg-slate-100 py-3 text-sm font-semibold text-slate-700 active:bg-slate-200 disabled:opacity-60 dark:bg-slate-800 dark:text-slate-200 dark:active:bg-slate-700"
            >
              다운로드
            </button>
          </div>
        </div>
      )}

      {shareReady && shareErr && (
        <>
          <button
            aria-hidden
            tabIndex={-1}
            onClick={() => { setShareReady(null); setShareErr(null); }}
            className="fixed inset-0 z-30 cursor-default bg-black/30"
          />
          <div className="fixed inset-x-0 bottom-24 z-40 flex flex-col items-center gap-3 px-4">
            <div className="max-w-xs rounded-lg bg-rose-600 px-3 py-2 text-center text-xs font-semibold leading-relaxed text-white shadow">
              앱에서는 PDF 파일 공유가 막혀 있어요.
              <br />
              텍스트로 공유하거나(악보 제외), 다운로드 후 파일에서 공유하세요.
            </div>
            <button
              onClick={async () => { await shareText(); setShareReady(null); setShareErr(null); }}
              className="flex items-center gap-2 rounded-full bg-indigo-600 px-6 py-3 text-sm font-bold text-white shadow-lg active:bg-indigo-700"
            >
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 1 0 0 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186 9.566-5.314m-9.566 7.5 9.566 5.314m0 0a2.25 2.25 0 1 0 3.935 2.186 2.25 2.25 0 0 0-3.935-2.186Zm0-12.814a2.25 2.25 0 1 0 3.933-2.185 2.25 2.25 0 0 0-3.933 2.185Z" />
              </svg>
              텍스트로 공유
            </button>
          </div>
        </>
      )}

      {driveLink && (
        <>
          <button
            aria-hidden
            tabIndex={-1}
            onClick={() => setDriveLink(null)}
            className="fixed inset-0 z-30 cursor-default bg-black/30"
          />
          <div className="fixed inset-x-0 bottom-24 z-40 flex flex-col items-center gap-3 px-4">
            <div className="max-w-xs rounded-lg bg-slate-800 px-3 py-2 text-center text-xs font-semibold leading-relaxed text-white shadow dark:bg-slate-700">
              드라이브에 PDF를 올렸어요.
              <br />
              아래 버튼으로 링크를 공유하세요.
            </div>
            <button
              onClick={shareDriveLink}
              className="flex items-center gap-2 rounded-full bg-emerald-600 px-6 py-3 text-sm font-bold text-white shadow-lg active:bg-emerald-700"
            >
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 1 0 0 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186 9.566-5.314m-9.566 7.5 9.566 5.314m0 0a2.25 2.25 0 1 0 3.935 2.186 2.25 2.25 0 0 0-3.935-2.186Zm0-12.814a2.25 2.25 0 1 0 3.933-2.185 2.25 2.25 0 0 0-3.933 2.185Z" />
              </svg>
              드라이브 링크 공유
            </button>
          </div>
        </>
      )}

      {listPrompt && (
        <>
          <button
            aria-hidden
            tabIndex={-1}
            onClick={() => setListPrompt(null)}
            className="fixed inset-0 z-30 cursor-default bg-black/30"
          />
          <div className="fixed inset-x-0 bottom-24 z-40 flex flex-col items-center gap-3 px-4">
            <div className="max-w-xs rounded-lg bg-slate-800 px-3 py-2 text-center text-xs font-semibold leading-relaxed text-white shadow dark:bg-slate-700">
              카톡은 파일과 글을 함께 받지 못해요.
              <br />
              곡 목록은 따로 한 번 더 보내세요.
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={async () => {
                  const text = listPrompt;
                  try {
                    await navigator.share({ text });
                    setListPrompt(null);
                  } catch (e) {
                    if ((e as { name?: string })?.name === "AbortError") return;
                    const ok = await copyText(text);
                    setListPrompt(null);
                    flash(ok ? "곡 목록을 복사했어요" : "공유에 실패했어요");
                  }
                }}
                className="flex items-center gap-2 rounded-full bg-indigo-600 px-5 py-3 text-sm font-bold text-white shadow-lg active:bg-indigo-700"
              >
                <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 1 0 0 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186 9.566-5.314m-9.566 7.5 9.566 5.314m0 0a2.25 2.25 0 1 0 3.935 2.186 2.25 2.25 0 0 0-3.935-2.186Zm0-12.814a2.25 2.25 0 1 0 3.933-2.185 2.25 2.25 0 0 0-3.933 2.185Z" />
                </svg>
                곡 목록 공유
              </button>
              <button
                onClick={async () => {
                  const ok = await copyText(listPrompt);
                  setListPrompt(null);
                  flash(ok ? "곡 목록을 복사했어요 · 붙여넣기 하세요" : "복사에 실패했어요");
                }}
                className="rounded-full bg-white px-5 py-3 text-sm font-bold text-slate-700 shadow-lg ring-1 ring-slate-200 active:bg-slate-100 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700"
              >
                복사
              </button>
            </div>
          </div>
        </>
      )}

      {showView && (
        <ContiView name={active.name} items={conti} songById={songById} onClose={() => setShowView(false)} />
      )}

      {toast && !shareReady && !driveLink && (
        <div className="fixed inset-x-0 bottom-24 z-30 mx-auto w-fit rounded-full bg-slate-900 px-4 py-2 text-sm text-white shadow-lg dark:bg-slate-200 dark:text-slate-900">
          {toast}
        </div>
      )}

      {confirmRemove && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-6"
          onClick={() => setConfirmRemove(null)}
        >
          <div
            className="w-full max-w-xs rounded-2xl bg-white p-5 text-center shadow-xl dark:bg-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="truncate text-base font-semibold text-slate-900 dark:text-slate-100">
              {songById.get(confirmRemove)?.title}
            </p>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">이 곡을 콘티에서 뺄까요?</p>
            <div className="mt-5 flex gap-2">
              <button
                onClick={() => setConfirmRemove(null)}
                className="flex-1 rounded-lg border border-slate-200 py-2.5 text-sm font-semibold text-slate-600 dark:border-slate-600 dark:text-slate-300"
              >
                취소
              </button>
              <button
                onClick={() => { remove(confirmRemove); setConfirmRemove(null); }}
                className="flex-1 rounded-lg bg-rose-600 py-2.5 text-sm font-semibold text-white active:bg-rose-700"
              >
                빼기
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmClear && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-6"
          onClick={() => setConfirmClear(false)}
        >
          <div
            className="w-full max-w-xs rounded-2xl bg-white p-5 text-center shadow-xl dark:bg-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
              콘티를 비우시겠습니까?
            </p>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              이 콘티의 곡이 모두 사라져요.
            </p>
            <div className="mt-5 flex gap-2">
              <button
                onClick={() => setConfirmClear(false)}
                className="flex-1 rounded-lg border border-slate-200 py-2.5 text-sm font-semibold text-slate-600 dark:border-slate-600 dark:text-slate-300"
              >
                취소
              </button>
              <button
                onClick={() => { clear(); setConfirmClear(false); flash("콘티를 비웠어요"); }}
                className="flex-1 rounded-lg bg-rose-600 py-2.5 text-sm font-semibold text-white active:bg-rose-700"
              >
                비우기
              </button>
            </div>
          </div>
        </div>
      )}

      {reorderContis && (
        <div
          className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-3"
          onClick={() => setReorderContis(false)}
        >
          <div
            className="flex max-h-[80vh] w-full max-w-sm flex-col overflow-hidden rounded-3xl bg-white p-4 shadow-2xl ring-1 ring-black/5 dark:bg-slate-800 dark:ring-white/10"
            onClick={(e) => e.stopPropagation()}
            style={{ animation: "wlSheetUp .18s ease-out" }}
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-200 dark:bg-slate-600" />
            <p className="text-center text-sm font-semibold text-slate-500 dark:text-slate-400">
              콘티 순서 변경
            </p>
            <p className="mb-3 mt-0.5 text-center text-xs text-slate-400 dark:text-slate-500">
              끌어서(모바일은 길게 눌러서) 옮기세요
            </p>
            {/* past ten contis the list gets its own scroll, so 콘티 순서 변경
                keeps its title and 완료 button in place */}
            <ul
              className="min-h-0 flex-1 space-y-1.5 overflow-y-auto overscroll-contain"
              style={{ maxHeight: contis.length > 10 ? CONTI_ROWS_MAX : undefined }}
              ref={cListRef}
            >
              {orderedContis.map((c, i) => (
                <li
                  key={c.id}
                  onPointerDown={(e) => cPointerDown(e, c.id)}
                  onPointerMove={cPointerMove}
                  onPointerUp={cPointerUp}
                  onPointerCancel={cPointerUp}
                  onContextMenu={(e) => e.preventDefault()}
                  style={{ touchAction: "pan-y" }}
                  className={
                    "flex cursor-grab select-none items-center gap-2 rounded-xl px-3 py-2.5 transition-shadow active:cursor-grabbing " +
                    (c.id === activeId ? "bg-indigo-50 dark:bg-indigo-500/15" : "bg-slate-50 dark:bg-slate-700/50") +
                    (cDragId === c.id ? " opacity-80 shadow-lg ring-2 ring-indigo-400" : "")
                  }
                >
                  <span className="flex w-6 shrink-0 flex-col items-center text-slate-300 dark:text-slate-500">
                    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                      <circle cx="8" cy="6" r="1.5" /><circle cx="16" cy="6" r="1.5" /><circle cx="8" cy="12" r="1.5" /><circle cx="16" cy="12" r="1.5" /><circle cx="8" cy="18" r="1.5" /><circle cx="16" cy="18" r="1.5" />
                    </svg>
                    <span className="mt-0.5 text-[11px] font-bold leading-none text-slate-400">{i + 1}</span>
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-700 dark:text-slate-200">
                    {c.name}
                    <span className="ml-1 text-xs font-normal text-slate-400">({songCount(c)}곡)</span>
                  </span>
                </li>
              ))}
            </ul>
            <button
              onClick={() => setReorderContis(false)}
              className="mt-3 w-full rounded-2xl bg-indigo-600 py-3 text-sm font-bold text-white active:bg-indigo-700"
            >
              완료
            </button>
          </div>
        </div>
      )}

      {confirmDelete && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-6"
          onClick={() => setConfirmDelete(false)}
        >
          <div
            className="w-full max-w-xs rounded-2xl bg-white p-5 text-center shadow-xl dark:bg-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="truncate text-base font-semibold text-slate-900 dark:text-slate-100">
              {active.name}
            </p>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              이 콘티를 삭제할까요?
            </p>
            <div className="mt-5 flex gap-2">
              <button
                onClick={() => setConfirmDelete(false)}
                className="flex-1 rounded-lg border border-slate-200 py-2.5 text-sm font-semibold text-slate-600 dark:border-slate-600 dark:text-slate-300"
              >
                취소
              </button>
              <button
                onClick={() => { deleteConti(activeId); setConfirmDelete(false); }}
                className="flex-1 rounded-lg bg-rose-600 py-2.5 text-sm font-semibold text-white active:bg-rose-700"
              >
                삭제
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Multi-line 메모 field for a conti row: a borderless textarea that grows with
 *  its content so line breaks (Enter) are kept and fully visible. */
function ContiMemoField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const resize = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  useEffect(resize, [value]);
  return (
    <textarea
      ref={ref}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onInput={resize}
      rows={1}
      placeholder="메모 추가"
      className="-mx-1 mt-0.5 w-full min-w-0 resize-none overflow-hidden rounded bg-transparent px-1 py-0.5 text-xs leading-relaxed text-slate-500 outline-none placeholder:text-slate-400 focus:bg-white dark:text-slate-400 dark:placeholder:text-slate-600 dark:focus:bg-slate-900"
    />
  );
}
