import { forwardRef, useEffect, useMemo, useRef, useState } from "react";
import type { Song } from "../types";
import { getContiState, setContiForm, type ContiItem, type SheetStroke, type SheetText } from "../lib/useConti";
import { chosenKeys, contiForm, contiSheets, getSongAttach, removeSongSheet, replaceSongSheet, restoreSongSheetOriginal, setSongMemo, setSongNote, setSongSheetDraws, setSongSheetOrigin, setSongSheetTexts, playlistLinks, useSongAttach, withSongKeys } from "../lib/songAttach";
import { youtubePlaylistUrl, openYouTube } from "../lib/share";
import { fetchSheetInteractive, loadSheet, removeSheetEverywhere, saveSheetFromFile } from "../lib/attachments";
import { driveEnabled } from "../lib/drive";
import { registerBack, useBackDismiss } from "../lib/backStack";
import { CropModal, SheetLightbox, recropFromOrigin } from "./SongAttach";
import FormScopeButton from "./FormScopeButton";
import SongFormBoxes, { insertFormBox } from "./SongFormBoxes";
import PresetChips from "./PresetChips";
import { presetInsertText } from "../lib/songForm";

/** How wide a sheet may be drawn. Past this a sheet stops growing with the
 *  window: a whole staff stretched across a desktop screen reads worse than a
 *  page-shaped one, and the proportions stay those of the sheet itself. */
const MAX_SHEET_W = 960;
type SheetRect = { x: number; y: number; w: number; h: number };
// 한 장씩 page: song info above the sheet, or beside it on a wide landscape screen
const PAGE_ROW = "flex min-h-0 flex-1 flex-col md:landscape:flex-row md:landscape:gap-4";
// (the column is too narrow for eight preset chips in a row)
const PAGE_SIDE =
  "shrink-0 md:landscape:w-64 md:landscape:overflow-y-auto md:landscape:[&_[data-preset-row]]:grid-cols-4";
const PAGE_SHEET = "mt-1.5 min-h-0 flex-1 md:landscape:mt-0";

type Page =
  | { kind: "info"; item: ContiItem; song: Song; aid?: string; n: number }
  | { kind: "sheet"; item: ContiItem; song: Song; aid: string; n: number };

/** In-app, read-only view of a conti (same content as the shared PDF). */
export default function ContiView({
  name,
  items,
  songById,
  onClose,
}: {
  name: string;
  items: ContiItem[];
  songById: Map<string, Song>;
  onClose: () => void;
}) {
  const attach = useSongAttach();
  // songs deleted from the catalog stay in the conti but aren't shown — or played
  const playlistUrl = youtubePlaylistUrl(items.filter((c) => songById.has(c.id)).flatMap((c) => playlistLinks(attach[c.id], c.play)));
  const [mode, setMode] = useState<"scroll" | "page">("page");
  const [page, setPage] = useState(0);
  const swipeRef = useRef<{ x: number; y: number } | null>(null);
  const [sheetMenu, setSheetMenu] = useState<{ songId: string; aid: string } | null>(null);
  const [cropFile, setCropFile] = useState<File | null>(null);
  // `origin`: the crop opens on the sheet's kept original (see startCrop)
  const cropTarget = useRef<{
    songId: string;
    aid: string;
    origin?: { aid: string; crop: SheetRect; frame?: SheetRect };
  } | null>(null);
  const [textTarget, setTextTarget] = useState<{ songId: string; aid: string } | null>(null);
  useBackDismiss(sheetMenu != null, () => setSheetMenu(null));
  // what's open on top of the viewer, for the Esc key (read from a ref: the
  // key listener is registered once)
  const overlayRef = useRef<"menu" | "editor" | null>(null);
  overlayRef.current = sheetMenu ? "menu" : cropFile || textTarget ? "editor" : null;

  const startText = (songId: string, aid: string) => {
    setSheetMenu(null);
    setTextTarget({ songId, aid });
  };

  const startCrop = async (songId: string, aid: string) => {
    setSheetMenu(null);
    // a sheet cut from a kept original is re-cropped on that original, with its
    // frame in place: it can be widened again, or 전체 restores the original
    const o = attach[songId]?.sheetOrigins?.[aid];
    const origin = o?.crop ? { aid: o.aid, crop: o.crop, frame: o.frame } : undefined;
    const src = origin?.aid ?? aid;
    const dataUrl = (await loadSheet(src)) ?? (await fetchSheetInteractive(src));
    if (!dataUrl) return;
    try {
      const blob = await (await fetch(dataUrl)).blob();
      cropTarget.current = { songId, aid, origin };
      setCropFile(new File([blob], "sheet.jpg", { type: blob.type || "image/jpeg" }));
    } catch {
      /* ignore */
    }
  };
  const onCropDone = async (
    newFile: File | null,
    crop?: SheetRect,
    wasCropped?: boolean,
    frame?: SheetRect
  ) => {
    const t = cropTarget.current;
    cropTarget.current = null;
    setCropFile(null);
    if (newFile && t?.origin) {
      const title = songById.get(t.songId)?.title ?? "";
      await recropFromOrigin(t.songId, title, t.aid, t.origin.aid, newFile, crop, wasCropped, frame, () =>
        console.warn("[conti view] crop save failed")
      );
      return;
    }
    if (newFile && t) {
      const title = songById.get(t.songId)?.title ?? "";
      let newAid: string;
      try {
        newAid = await saveSheetFromFile(newFile, title);
      } catch (e) {
        console.warn("[conti view] crop save failed", e); // the sheet stays as it was
        return;
      }
      // re-cropped or removed while saving: leave it (and its file) alone
      if (!getSongAttach(t.songId)?.sheets?.includes(t.aid)) {
        removeSheetEverywhere(newAid);
        return;
      }
      const hadOrigin = getSongAttach(t.songId)?.sheetOrigins?.[t.aid] != null;
      replaceSongSheet(t.songId, t.aid, newAid, crop);
      // keep the untouched image so the crop can be undone later. It is already
      // stored as t.aid, so keep that file instead of uploading a second copy
      // (which orphaned the first).
      if (!hadOrigin && wasCropped) {
        setSongSheetOrigin(t.songId, newAid, { aid: t.aid, crop, frame });
      } else {
        removeSheetEverywhere(t.aid);
      }
    }
  };
  const restoreOriginal = (songId: string, aid: string) => {
    setSheetMenu(null);
    if (restoreSongSheetOriginal(songId, aid)) removeSheetEverywhere(aid);
  };
  const deleteSheet = (songId: string, aid: string) => {
    setSheetMenu(null);
    if (!getSongAttach(songId)?.sheets?.includes(aid)) return; // replaced meanwhile
    const orphan = removeSongSheet(songId, aid);
    removeSheetEverywhere(aid);
    if (orphan) removeSheetEverywhere(orphan);
  };

  const rows = useMemo(
    () =>
      items
        .map((it) => ({ item: it, song: songById.get(it.id) }))
        .filter((r): r is { item: ContiItem; song: Song } => Boolean(r.song))
        .map((r) => ({ ...r, item: withSongKeys(r.item, r.song.keys) })),
    [items, songById]
  );

  // flatten to PDF-like pages: info(+first sheet), then one page per extra sheet
  const pages = useMemo(() => {
    const p: Page[] = [];
    rows.forEach(({ item, song }, i) => {
      // only the sheets this conti shows (its key, and the ones checked)
      const sheets = contiSheets(attach[item.id], item);
      p.push({ kind: "info", item, song, aid: sheets[0], n: i + 1 });
      for (let k = 1; k < sheets.length; k++) p.push({ kind: "sheet", item, song, aid: sheets[k], n: i + 1 });
    });
    return p;
  }, [rows, attach]);
  const total = pages.length;

  // ---- close on mobile back / Esc ----
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closedRef = useRef(false);
  const dismissRef = useRef<((popHistory: boolean) => void) | null>(null);
  const close = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    onCloseRef.current();
    dismissRef.current?.(true);
  };
  useEffect(() => {
    dismissRef.current = registerBack(() => {
      if (closedRef.current) return;
      closedRef.current = true;
      onCloseRef.current();
    });
    // Esc closes only the topmost thing: the sheet menu if it's open; nothing
    // while the crop / text editor is up (it handles its own Esc — closing the
    // whole viewer underneath would throw that work away); else the viewer
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (overlayRef.current === "menu") setSheetMenu(null);
      else if (!overlayRef.current) close();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      dismissRef.current?.(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const go = (d: number) => setPage((p) => Math.min(total - 1, Math.max(0, p + d)));
  // flip pages with the mouse wheel / trackpad (one notch = one page)
  const wheelLock = useRef(false);
  const wheelTimer = useRef<number | undefined>(undefined);
  const onWheel = (e: React.WheelEvent) => {
    // over a side column with more than fits, the wheel scrolls that
    const side = (e.target as Element).closest("[data-page-side]");
    if (side && side.scrollHeight > side.clientHeight && getComputedStyle(side).overflowY === "auto") return;
    // unlock only once the wheel has been quiet for a moment: a trackpad flick
    // keeps sending (inertia) events for a second or more, and a fixed timer
    // let one flick flip several pages
    window.clearTimeout(wheelTimer.current);
    wheelTimer.current = window.setTimeout(() => {
      wheelLock.current = false;
    }, 350);
    if (Math.abs(e.deltaY) < 8 || wheelLock.current) return;
    wheelLock.current = true;
    go(e.deltaY > 0 ? 1 : -1);
  };
  useEffect(() => {
    if (page > total - 1) setPage(Math.max(0, total - 1));
  }, [total, page]);
  useEffect(() => {
    if (mode !== "page") return;
    const onKey = (e: KeyboardEvent) => {
      // typing in the 송폼/메모 fields: arrows must move the caret, not flip pages
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, total]);

  const cur = pages[page];

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-white dark:bg-slate-900">
      {/* one slim line, so the sheets get as much of the screen as possible */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3 py-1.5 dark:border-slate-800">
        <p className="min-w-0 truncate text-base font-bold text-slate-900 dark:text-slate-50">
          {name}
          <span className="ml-1.5 text-xs font-normal text-slate-400 dark:text-slate-500">{rows.length}곡</span>
        </p>
        <div className="flex shrink-0 items-center gap-1.5">
          {/* scroll / page toggle */}
          <div className="flex rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
            <button
              onClick={() => setMode("scroll")}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                mode === "scroll" ? "bg-white text-indigo-600 shadow-sm dark:bg-slate-700 dark:text-indigo-300" : "text-slate-500 dark:text-slate-400"
              }`}
            >
              스크롤
            </button>
            <button
              onClick={() => setMode("page")}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                mode === "page" ? "bg-white text-indigo-600 shadow-sm dark:bg-slate-700 dark:text-indigo-300" : "text-slate-500 dark:text-slate-400"
              }`}
            >
              한 장씩
            </button>
          </div>
          {playlistUrl && (
            <a
              href={playlistUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => { e.preventDefault(); openYouTube(playlistUrl); }}
              aria-label="유튜브 재생목록"
              className="rounded-full p-1 text-red-600 active:bg-red-50 dark:text-red-500"
            >
              <svg className="h-7 w-7" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2 31 31 0 0 0 0 12a31 31 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1A31 31 0 0 0 24 12a31 31 0 0 0-.5-5.8ZM9.6 15.6V8.4l6.3 3.6-6.3 3.6Z" />
              </svg>
            </a>
          )}
          <button
            onClick={close}
            aria-label="닫기"
            className="rounded-full p-1.5 text-slate-500 active:bg-slate-100 dark:text-slate-300 dark:active:bg-slate-800"
          >
            <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      {mode === "scroll" ? (
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-5xl space-y-6 px-2 py-3 pb-24">
            {rows.map(({ item, song }, i) => (
              <SongBlock
                key={item.id}
                item={item}
                song={song}
                n={i + 1}
                attach={attach}
                onMenu={(aid) => setSheetMenu({ songId: item.id, aid })}
              />
            ))}
          </div>
        </div>
      ) : (
        <div className="relative flex-1 overflow-hidden" onWheel={onWheel}>
          <div
            className="flex h-full justify-center px-1 py-1.5"
            style={{ touchAction: "pan-y" }}
            onPointerDown={(e) => {
              if (e.pointerType !== "touch") return;
              // sideways on the 송폼 or its chips is moving a box, not a page
              if ((e.target as Element).closest("[data-boxwrap], [data-preset-bar]")) return;
              swipeRef.current = { x: e.clientX, y: e.clientY };
            }}
            onPointerUp={(e) => {
              const s = swipeRef.current;
              swipeRef.current = null;
              if (!s) return;
              const dx = e.clientX - s.x;
              const dy = e.clientY - s.y;
              if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
            }}
            onPointerCancel={() => {
              swipeRef.current = null;
            }}
          >
            <div className="flex h-full w-full max-w-5xl flex-col">
              {/* on a landscape screen the song's title, 송폼 and memo sit in a
                  column beside the sheet, so the sheet gets the full height */}
              {cur &&
                (cur.kind === "info" ? (
                  <div className={PAGE_ROW}>
                    <div data-page-side className={PAGE_SIDE}>
                      <div className="flex items-baseline gap-2">
                        <span className="text-xl font-extrabold text-indigo-300 dark:text-indigo-400/70">{cur.n}</span>
                        <h2 className="text-xl font-bold text-slate-900 dark:text-slate-50">{cur.song.title}</h2>
                        {(cur.item.key || cur.song.keys.length > 0) && (
                          <span className="text-sm font-bold text-indigo-600 dark:text-indigo-300">
                            {cur.item.key ? chosenKeys(cur.item.key).join(" / ") : cur.song.keys.join(" / ")}
                          </span>
                        )}
                      </div>
                      {/* keyed per song: flipping pages must not hand one song's
                          송폼 undo history / chip target to the next song */}
                      <NoteEditor key={cur.item.id} item={cur.item} attach={attach} indent="ml-7" size="lg" />
                    </div>
                    {cur.aid && (
                      <div className={PAGE_SHEET}>
                        <SheetFigure
                          key={cur.aid}
                          aid={cur.aid}
                          texts={attach[cur.item.id]?.sheetTexts?.[cur.aid] ?? []}
                          strokes={attach[cur.item.id]?.sheetDraws?.[cur.aid] ?? []}
                          fit
                          onMenu={() => setSheetMenu({ songId: cur.item.id, aid: cur.aid! })}
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  <div className={PAGE_ROW}>
                    <div data-page-side className={PAGE_SIDE}>
                      <div className="mb-1 flex items-baseline gap-2">
                        <span className="text-sm font-bold text-indigo-300 dark:text-indigo-400/70">{cur.n}</span>
                        <span className="truncate text-sm font-semibold text-slate-500 dark:text-slate-400">{cur.song.title}</span>
                      </div>
                      <NoteEditor key={cur.item.id} item={cur.item} attach={attach} indent="ml-5" size="sm" />
                    </div>
                    <div className={PAGE_SHEET}>
                      <SheetFigure
                        key={cur.aid}
                        aid={cur.aid}
                        texts={attach[cur.item.id]?.sheetTexts?.[cur.aid] ?? []}
                        strokes={attach[cur.item.id]?.sheetDraws?.[cur.aid] ?? []}
                        fit
                        onMenu={() => setSheetMenu({ songId: cur.item.id, aid: cur.aid })}
                      />
                    </div>
                  </div>
                ))}
            </div>
          </div>

          {total > 1 && (
            <>
              <button
                onClick={() => go(-1)}
                disabled={page === 0}
                aria-label="이전"
                className="absolute left-1 top-1/2 -translate-y-1/2 rounded-full bg-slate-900/10 p-2 text-slate-700 active:bg-slate-900/20 disabled:opacity-30 dark:bg-white/10 dark:text-slate-200"
              >
                <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5 8.25 12l7.5-7.5" />
                </svg>
              </button>
              <button
                onClick={() => go(1)}
                disabled={page >= total - 1}
                aria-label="다음"
                className="absolute right-1 top-1/2 -translate-y-1/2 rounded-full bg-slate-900/10 p-2 text-slate-700 active:bg-slate-900/20 disabled:opacity-30 dark:bg-white/10 dark:text-slate-200"
              >
                <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" />
                </svg>
              </button>
              <span className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-slate-900/70 px-3 py-1 text-xs font-semibold text-white">
                {page + 1} / {total}
              </span>
            </>
          )}
        </div>
      )}

      {sheetMenu && (
        <div
          className="fixed inset-0 z-[55] flex items-end justify-center bg-black/50 p-3 backdrop-blur-sm"
          onClick={() => setSheetMenu(null)}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-white p-4 shadow-2xl ring-1 ring-black/5 dark:bg-slate-800 dark:ring-white/10"
            onClick={(e) => e.stopPropagation()}
            style={{ animation: "wlSheetUp .18s ease-out" }}
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-200 dark:bg-slate-600" />
            <div className="grid grid-cols-2 gap-2.5">
              <button
                onClick={() => startCrop(sheetMenu.songId, sheetMenu.aid)}
                className="flex flex-col items-center gap-1.5 rounded-2xl bg-slate-50 py-4 text-slate-700 transition active:scale-95 active:bg-slate-100 dark:bg-slate-700/50 dark:text-slate-200 dark:active:bg-slate-700"
              >
                <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
                  <circle cx="6" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8 8l12 8M8 16L20 8" />
                </svg>
                <span className="text-sm font-semibold">자르기</span>
              </button>
              <button
                onClick={() => startText(sheetMenu.songId, sheetMenu.aid)}
                className="flex flex-col items-center gap-1.5 rounded-2xl bg-slate-50 py-4 text-slate-700 transition active:scale-95 active:bg-slate-100 dark:bg-slate-700/50 dark:text-slate-200 dark:active:bg-slate-700"
              >
                <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 7V5.5h16V7M12 5.5V19m-3 0h6" />
                </svg>
                <span className="text-sm font-semibold">텍스트</span>
              </button>
              {attach[sheetMenu.songId]?.sheetOrigins?.[sheetMenu.aid] ? (
                <button
                  onClick={() => restoreOriginal(sheetMenu.songId, sheetMenu.aid)}
                  className="flex flex-col items-center gap-1.5 rounded-2xl bg-slate-50 py-4 text-slate-700 transition active:scale-95 active:bg-slate-100 dark:bg-slate-700/50 dark:text-slate-200 dark:active:bg-slate-700"
                >
                  <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 9h11a5 5 0 0 1 0 10h-3M4 9l4-4M4 9l4 4" />
                  </svg>
                  <span className="text-sm font-semibold">원본으로</span>
                </button>
              ) : (
                <button
                  onClick={() => setSheetMenu(null)}
                  className="flex flex-col items-center gap-1.5 rounded-2xl bg-slate-50 py-4 text-slate-500 transition active:scale-95 active:bg-slate-100 dark:bg-slate-700/50 dark:text-slate-400 dark:active:bg-slate-700"
                >
                  <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                  </svg>
                  <span className="text-sm font-semibold">취소</span>
                </button>
              )}
              <button
                onClick={() => deleteSheet(sheetMenu.songId, sheetMenu.aid)}
                className="flex flex-col items-center gap-1.5 rounded-2xl bg-rose-50 py-4 text-rose-600 transition active:scale-95 active:bg-rose-100 dark:bg-rose-500/10 dark:text-rose-400 dark:active:bg-rose-500/20"
              >
                <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 7h12M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7m-7 0 .7 11a2 2 0 0 0 2 1.9h2.6a2 2 0 0 0 2-1.9L17 7" />
                </svg>
                <span className="text-sm font-semibold">삭제</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {cropFile && (
        <CropModal
          file={cropFile}
          initial={cropTarget.current?.origin?.frame ?? cropTarget.current?.origin?.crop}
          onDone={onCropDone}
        />
      )}

      {textTarget && (
        <SheetLightbox
          ids={[textTarget.aid]}
          start={0}
          texts={{ [textTarget.aid]: attach[textTarget.songId]?.sheetTexts?.[textTarget.aid] ?? [] }}
          draws={{ [textTarget.aid]: attach[textTarget.songId]?.sheetDraws?.[textTarget.aid] ?? [] }}
          onTexts={(aid, list) => setSongSheetTexts(textTarget.songId, aid, list)}
          onDraws={(aid, list) => setSongSheetDraws(textTarget.songId, aid, list)}
          onClose={() => setTextTarget(null)}
        />
      )}
    </div>
  );
}

function SongBlock({
  item,
  song,
  n,
  attach,
  firstSheetOnly = false,
  onMenu,
}: {
  item: ContiItem;
  song: Song;
  n: number;
  attach: ReturnType<typeof useSongAttach>;
  firstSheetOnly?: boolean;
  onMenu?: (aid: string) => void;
}) {
  const a = attach[item.id];
  const keys = item.key ? chosenKeys(item.key).join(" / ") : song.keys.join(" / ");
  const sheets = contiSheets(a, item);
  const shown = firstSheetOnly ? sheets.slice(0, 1) : sheets;
  return (
    <section>
      <div className="flex items-baseline gap-2">
        <span className="text-xl font-extrabold text-indigo-300 dark:text-indigo-400/70">{n}</span>
        <h2 className="text-xl font-bold text-slate-900 dark:text-slate-50">{song.title}</h2>
        {keys && <span className="text-sm font-bold text-indigo-600 dark:text-indigo-300">{keys}</span>}
      </div>
      <NoteEditor item={item} attach={attach} indent="ml-7" size="lg" />
      {shown.map((aid) => (
        <SheetFigure
          key={aid}
          aid={aid}
          texts={a?.sheetTexts?.[aid] ?? []}
          strokes={a?.sheetDraws?.[aid] ?? []}
          onMenu={onMenu ? () => onMenu(aid) : undefined}
        />
      ))}
    </section>
  );
}

function SheetFigure({
  aid,
  texts,
  strokes = [],
  fit = false,
  onMenu,
}: {
  aid: string;
  texts: SheetText[];
  strokes?: SheetStroke[];
  fit?: boolean;
  onMenu?: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [needsSync, setNeedsSync] = useState(false);
  const [w, setW] = useState(0);
  const [h, setH] = useState(0);
  const [box, setBox] = useState<{ l: number; t: number; w: number; h: number } | null>(null);
  // the size the sheet is drawn at in 한 장씩 view — worked out here rather than
  // left to CSS, because a plain `width:100%` keeps its width when max-height
  // clips it and the sheet comes out stretched sideways
  const [fitBox, setFitBox] = useState<{ w: number; h: number } | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    loadSheet(aid).then((u) => {
      if (!alive) return;
      if (u) setUrl(u);
      else setNeedsSync(driveEnabled());
    });
    return () => {
      alive = false;
    };
  }, [aid]);

  const measure = () => {
    const img = imgRef.current;
    if (!img) return;
    if (fit && wrapRef.current) {
      const cr = wrapRef.current.getBoundingClientRect();
      if (img.naturalWidth && img.naturalHeight && cr.width && cr.height) {
        // fill the space the page gives it, keeping the sheet's own proportions
        const scale = Math.min(cr.width / img.naturalWidth, cr.height / img.naturalHeight);
        const next = { w: Math.round(img.naturalWidth * scale), h: Math.round(img.naturalHeight * scale) };
        setFitBox((p) => (p && p.w === next.w && p.h === next.h ? p : next));
      }
      const ir = img.getBoundingClientRect();
      setBox({ l: ir.left - cr.left, t: ir.top - cr.top, w: ir.width, h: ir.height });
    } else {
      setW(img.clientWidth);
      setH(img.clientHeight);
    }
  };
  useEffect(() => {
    measure();
    // re-measure after layout settles (flex / fold / address-bar changes)
    const raf = requestAnimationFrame(measure);
    let ro: ResizeObserver | undefined;
    // scroll mode sizes its overlays from the image itself, which also changes
    // width without a window resize (e.g. a scrollbar appearing as more sheets
    // load) — watch it too, or the text/strokes drift off the notes
    const target = fit ? wrapRef.current : imgRef.current;
    if (target && "ResizeObserver" in window) {
      ro = new ResizeObserver(() => measure());
      ro.observe(target);
    }
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
    // fitBox: once the computed size is applied, measure the drawn image again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, fitBox]);

  const sync = async () => {
    const u = await fetchSheetInteractive(aid);
    if (u) {
      setNeedsSync(false);
      setUrl(u);
    }
  };

  const strokeSvg = (width: number, height: number) =>
    strokes.length && width && height ? (
      <svg width={width} height={height} className="pointer-events-none absolute left-0 top-0">
        {strokes.map((s, i) => (
          <polyline
            key={i}
            points={s.points.map((p) => `${p.x * width},${p.y * height}`).join(" ")}
            fill="none"
            stroke={s.color}
            strokeWidth={s.width * width}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={s.highlight ? 0.35 : 1}
          />
        ))}
      </svg>
    ) : null;

  const overlay = (width: number) =>
    texts.map((t, i) => (
      <span
        key={i}
        style={{
          position: "absolute",
          left: `${t.x * 100}%`,
          top: `${t.y * 100}%`,
          transform: "translate(-50%, -50%)",
          color: t.color,
          fontSize: width ? t.size * width : 16,
          fontWeight: 700,
          lineHeight: 1.15,
          // a label can hold more than one line
          whiteSpace: "pre",
          textAlign: "center",
        }}
      >
        {t.text}
      </span>
    ));

  if (url && fit) {
    return (
      // top-aligned: leftover height (a sheet narrower than the screen's shape)
      // goes below the sheet, not split above and below it
      <div ref={wrapRef} className="relative flex h-full w-full items-start justify-center">
        <img
          ref={imgRef}
          src={url}
          alt="악보"
          onLoad={measure}
          onContextMenu={onMenu ? (e) => { e.preventDefault(); onMenu(); } : undefined}
          // sized in measure(): fills the space whatever the source image's own
          // resolution was (a pasted screenshot holds fewer pixels than a photo)
          style={fitBox ? { width: fitBox.w, height: fitBox.h } : undefined}
          className="block max-h-full max-w-full"
        />
        {box && (
          <div className="pointer-events-none absolute" style={{ left: box.l, top: box.t, width: box.w, height: box.h }}>
            {strokeSvg(box.w, box.h)}
            {overlay(box.w)}
          </div>
        )}
      </div>
    );
  }
  if (url) {
    return (
      <div className="relative mx-auto mt-2" style={{ maxWidth: MAX_SHEET_W }}>
        <img
          ref={imgRef}
          src={url}
          alt="악보"
          onLoad={measure}
          onContextMenu={onMenu ? (e) => { e.preventDefault(); onMenu(); } : undefined}
          // 스크롤 view: the column's full width (not indented under the song
          // number), up to a size that still fits a laptop screen's height
          className="block w-full"
        />
        {strokeSvg(w, h)}
        {overlay(w)}
      </div>
    );
  }
  if (needsSync) {
    return (
      <div className={fit ? "flex h-full items-center justify-center" : ""}>
        <button
          onClick={sync}
          className={(fit ? "" : "mt-2 ") + "rounded-lg bg-slate-100 px-3 py-2 text-sm font-semibold text-indigo-600 dark:bg-slate-800 dark:text-indigo-400"}
        >
          악보 불러오기
        </button>
      </div>
    );
  }
  return (
    <div
      className={(fit ? "h-full" : "mt-2 h-24") + " animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800"}
    />
  );
}


/** A borderless textarea that grows with its content (no inner scrollbar). */
const GrowTextarea = forwardRef<
  HTMLTextAreaElement,
  {
    value: string;
    onChange: (v: string) => void;
    placeholder: string;
    className: string;
    onFocus?: () => void;
    onBlur?: () => void;
  }
>(function GrowTextarea({ value, onChange, placeholder, className, onFocus, onBlur }, extRef) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const setRef = (el: HTMLTextAreaElement | null) => {
    ref.current = el;
    if (typeof extRef === "function") extRef(el);
    else if (extRef) extRef.current = el;
  };
  const resize = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  useEffect(resize, [value]);
  return (
    <textarea
      ref={setRef}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onInput={resize}
      onFocus={onFocus}
      onBlur={onBlur}
      rows={1}
      placeholder={placeholder}
      className={className}
    />
  );
});

/** Inline, always-editable 송폼 + 메모 fields shown under a song in the viewer.
 *  The 송폼 field offers the same quick-insert presets as the conti list. */
function NoteEditor({
  item,
  attach,
  indent,
  size,
}: {
  item: ContiItem;
  attach: ReturnType<typeof useSongAttach>;
  indent: string;
  size: "lg" | "sm";
}) {
  const songId = item.id;
  const a = attach[songId];
  const base =
    "w-full resize-none overflow-hidden bg-transparent leading-snug outline-none placeholder:text-slate-300 dark:placeholder:text-slate-600";
  const focusWrap = "rounded-lg px-1 py-0.5";

  const [showPresets, setShowPresets] = useState(false);
  const [formSel, setFormSel] = useState("");
  // keep the preset bar up when it is tapped, even if the field blurs first
  // (some browsers blur regardless of preventDefault) — see Conti.tsx
  const presetHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepPresetBar = () => {
    if (presetHideTimer.current) {
      clearTimeout(presetHideTimer.current);
      presetHideTimer.current = null;
    }
  };
  const hidePresetBarSoon = (delay = 300) => {
    keepPresetBar();
    presetHideTimer.current = setTimeout(() => {
      presetHideTimer.current = null;
      setShowPresets(false);
    }, delay);
  };
  /** A tap inside the bar must not put it away. */
  const restorePresetFocus = () => keepPresetBar();
  useEffect(() => () => keepPresetBar(), []);
  return (
    <div className={`${indent} mt-1 space-y-2`}>
      <SongFormBoxes
        value={contiForm(a, item)}
        onChange={(v) => (item.form != null ? setContiForm(songId, v) : setSongNote(songId, v))}
        scope={item.form != null ? getContiState().activeId : "song"}
        onFocus={() => { keepPresetBar(); setShowPresets(true); }}
        onBlur={() => hidePresetBarSoon()}
        onSelect={setFormSel}
        size={size}
        className={focusWrap}
      />
      {showPresets && <FormScopeButton item={item} songForm={a?.note ?? ""} />}
      {showPresets && (
        <div
          onPointerDownCapture={keepPresetBar}
          onTouchStartCapture={keepPresetBar}
          onPointerUpCapture={restorePresetFocus}
        >
          <PresetChips
            selection={formSel}
            onInsert={(p) => insertFormBox(presetInsertText(p))}
            onInsertText={() => insertFormBox("", false)}
            className="py-1.5"
          />
        </div>
      )}
      <GrowTextarea
        value={a?.memo ?? ""}
        onChange={(v) => setSongMemo(songId, v)}
        placeholder="메모 추가"
        className={`${base} text-sm text-slate-500 dark:text-slate-400`}
      />
    </div>
  );
}
