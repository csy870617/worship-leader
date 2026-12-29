import { useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { data } from "../data";
import {
  addSong,
  getSongById,
  isOverridden,
  isUserSong,
  removeSong,
  resetOverride,
  updateSong,
} from "../lib/catalog";
import { TEMPO_LABEL, type Tempo } from "../types";
import { historyIdx } from "../lib/backStack";
import { sortKeys } from "../lib/keys";
import { getSongAttach, setSongSheetKey, useSongAttach } from "../lib/songAttach";
import {
  closeDraft,
  closeEdit,
  editLeft,
  formOf,
  hasDraftLeft,
  holdEdit,
  newDraft,
  openDraft,
  saveDraft,
  saveEdit,
  takeDraftLeft,
  type SongDraft,
  type SongEdit,
} from "../lib/songDraft";
import SongAttachEditor from "../components/SongAttach";

const KEY_CHOICES = ["C", "C#", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B", "Am", "Bm"];

// remount the form when the route id changes so stale state can't carry over
export default function EditSong() {
  const { id } = useParams();
  return id ? <ExistingSong key={id} id={id} /> : <NewSong />;
}

/** 곡 수정 — with the changes that weren't saved yet if the app closed on it */
function ExistingSong({ id }: { id: string }) {
  // `mine`: this page keeps the unsaved changes (not another tab on this song)
  const [open, setOpen] = useState<{ mine: boolean; left?: SongEdit; n: number } | null>(() =>
    editLeft(id) ? null : { mine: true, n: 0 }
  );
  useEffect(() => {
    if (open) return;
    let live = true;
    void holdEdit(id).then(
      (mine) => live && setOpen({ mine, left: (mine && editLeft(id)) || undefined, n: 0 })
    );
    return () => {
      live = false;
    };
  }, [open, id]);
  if (!open) return null;
  return (
    <EditSongForm
      key={open.n}
      id={id}
      left={open.left}
      keep={open.mine}
      onStartOver={() => setOpen({ mine: true, n: open.n + 1 })}
    />
  );
}

/** 곡 추가 — carrying on with what was being entered if the app closed on it */
function NewSong() {
  const [draft, setDraft] = useState<SongDraft | null>(() => (hasDraftLeft() ? null : newDraft()));
  useEffect(() => {
    if (draft) return;
    let live = true;
    void takeDraftLeft().then((left) => live && setDraft(left ?? newDraft()));
    return () => {
      live = false;
    };
  }, [draft]);
  if (!draft) return null;
  return <EditSongForm key={draft.id} draft={draft} onStartOver={() => setDraft(newDraft())} />;
}

function EditSongForm({
  id,
  draft,
  left,
  keep = true,
  onStartOver,
}: {
  id?: string;
  draft?: SongDraft;
  left?: SongEdit;
  keep?: boolean;
  onStartOver?: () => void;
}) {
  const navigate = useNavigate();
  // opened from a conti row: the conti, not the song's page, is the entry behind
  const fromConti = (useLocation().state as { from?: string } | null)?.from === "conti";
  const editing = id != null;
  const existing = editing ? getSongById(id) : undefined;
  // a new song's id is settled already, for its links and sheets to go on
  const songId = id ?? draft!.id;

  // the song as this form opened on it
  const [base] = useState(() => (existing ? formOf(existing) : undefined));
  const start = base ? { ...base, ...left } : draft?.form;
  const resumed = !!left || draft?.resumed === true;
  const [title, setTitle] = useState(start?.title ?? "");
  const [keys, setKeys] = useState<string[]>(start?.keys ?? []);
  const [tempos, setTempos] = useState<Tempo[]>(start?.tempos ?? []);
  const [themes, setThemes] = useState<string[]>(start?.themes ?? []);
  const [hymnNo, setHymnNo] = useState(start?.hymnNo ?? "");
  const [isHymn, setIsHymn] = useState(start?.isHymn ?? false);

  // A sheet can be tagged with a key just picked here. If the form is left
  // without saving that key (취소, back) — or a tagged key is taken off the
  // song — the tag would point at a key the song doesn't have and hide the
  // sheet: it goes back to showing for every key.
  useEffect(() => {
    if (!editing) openDraft(songId);
    return () => {
      if (!editing) closeDraft(songId);
      const saved = getSongById(songId)?.keys;
      if (!saved) return;
      for (const [aid, k] of Object.entries(getSongAttach(songId)?.sheetKeys ?? {}))
        if (!saved.includes(k)) setSongSheetKey(songId, aid, null);
    };
  }, [editing, songId]);

  // keep every change, the app may be closed at any moment
  const attached = useSongAttach()[songId];
  useEffect(() => {
    const form = { title, keys, tempos, themes, hymnNo, isHymn };
    if (!editing) saveDraft(songId, form);
    else if (keep && base) saveEdit(songId, form, base);
  }, [editing, keep, base, songId, title, keys, tempos, themes, hymnNo, isHymn, attached]);
  useEffect(() => {
    if (!editing || !keep) return;
    void holdEdit(songId);
    return () => closeEdit(songId);
  }, [editing, keep, songId]);
  useEffect(() => {
    // a link still being typed is only stored when its field loses focus
    const onHide = () => {
      const el = document.activeElement;
      if (document.visibilityState === "hidden" && el instanceof HTMLInputElement && el.type === "url") el.blur();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, []);

  if (editing && !existing) {
    return (
      <div className="px-4 py-16 text-center text-slate-500 dark:text-slate-400">
        곡을 찾을 수 없습니다.
      </div>
    );
  }
  const userSong = editing ? isUserSong(id!) : false;

  const toggle = <T,>(arr: T[], v: T, set: (x: T[]) => void) =>
    set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

  // An existing song is edited from its own page (수정), which is still the
  // entry behind this one: go back to it. Replacing this entry with another
  // /song/… left that page in history twice, so back seemed to do nothing.
  // Opened directly, there's nothing behind — show the song in place instead.
  const backToSong = (songId: string) => {
    if (historyIdx() > 0) navigate(-1);
    else navigate(`/song/${songId}`, { replace: true });
  };

  const save = () => {
    // a YouTube link still being typed is stored when its field loses focus,
    // which a tap on 저장 doesn't cause on every phone
    (document.activeElement as HTMLElement | null)?.blur();
    const t = title.trim();
    if (!t) {
      alert("곡 제목을 입력해 주세요.");
      return;
    }
    const input = {
      title: t,
      keys,
      tempos,
      themes,
      hymnNo: hymnNo.trim() ? Number(hymnNo.trim()) : null,
      isHymn,
    };
    if (editing && existing) {
      updateSong(existing.id, input);
      backToSong(existing.id);
    } else {
      const song = addSong(input, songId);
      navigate(`/song/${song.id}`, { replace: true });
    }
  };

  const chip = (active: boolean) =>
    `rounded-lg py-2 text-center text-sm font-semibold ${
      active
        ? "bg-indigo-600 text-white"
        : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
    }`;

  return (
    <div className="px-4 pb-6">
      {/* stays in view: the form is longer than a phone's screen */}
      <div className="sticky top-0 z-10 -mx-4 mb-4 grid grid-cols-3 items-center border-b border-slate-100 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
        <button
          onClick={() =>
            existing
              ? backToSong(existing.id)
              : historyIdx() > 0
              ? navigate(-1)
              : navigate("/browse", { replace: true })
          }
          className="-ml-2 justify-self-start rounded-lg px-2 py-1.5 text-sm text-slate-500 dark:text-slate-400"
        >
          취소
        </button>
        <h1 className="text-center text-base font-bold">{editing ? "곡 수정" : "곡 추가"}</h1>
        <button
          onClick={save}
          className="justify-self-end rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-bold text-white active:bg-indigo-700"
        >
          저장
        </button>
      </div>

      {resumed && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-lg bg-indigo-50 px-3 py-2 text-sm text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300">
          <span>{editing ? "저장하지 않은 수정 내용을 불러왔어요." : "작성하던 내용을 불러왔어요."}</span>
          <button
            onClick={() => {
              if (confirm(editing ? "불러온 수정 내용을 버리고 저장된 내용으로 되돌릴까요?" : "불러온 내용을 지우고 새로 쓸까요?"))
                onStartOver?.();
            }}
            className="shrink-0 font-semibold underline underline-offset-2"
          >
            {editing ? "되돌리기" : "새로 쓰기"}
          </button>
        </div>
      )}

      {/* what the song is · what's attached to it (side by side on a computer) */}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className={`${CARD} space-y-5`}>
          <label className="block">
            <Label>제목</Label>
            <input
              autoFocus={!editing && !resumed}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="곡 제목"
              className={`${INPUT} w-full py-2.5 font-semibold`}
            />
          </label>

          <div>
            <Label>코드</Label>
            <div className="grid grid-cols-8 gap-1.5">
              {KEY_CHOICES.map((k) => (
                <button key={k} onClick={() => toggle(keys, k, setKeys)} className={chip(keys.includes(k))}>
                  {k}
                </button>
              ))}
            </div>
          </div>

          <div>
            <Label>템포</Label>
            <div className="grid grid-cols-3 gap-1.5">
              {data.tempos.map((t) => (
                <button key={t} onClick={() => toggle(tempos, t, setTempos)} className={chip(tempos.includes(t))}>
                  {TEMPO_LABEL[t]}
                </button>
              ))}
            </div>
          </div>

          <div>
            <Label>주제</Label>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-2">
              {data.themes.map((t) => (
                <button key={t} onClick={() => toggle(themes, t, setThemes)} className={chip(themes.includes(t))}>
                  {t}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800">
            <button
              role="switch"
              aria-checked={isHymn}
              onClick={() => setIsHymn((v) => !v)}
              className="flex w-full items-center justify-between text-left"
            >
              <span className={LABEL}>찬송가로 분류</span>
              <span
                aria-hidden
                className={`flex h-6 w-11 items-center rounded-full p-0.5 transition ${
                  isHymn ? "justify-end bg-indigo-600" : "bg-slate-200 dark:bg-slate-700"
                }`}
              >
                <span className="h-5 w-5 rounded-full bg-white shadow" />
              </span>
            </button>
            <label className="flex items-center justify-between">
              <span className={LABEL}>새찬송가 번호</span>
              <input
                value={hymnNo}
                onChange={(e) => setHymnNo(e.target.value.replace(/[^0-9]/g, ""))}
                inputMode="numeric"
                placeholder="예: 305"
                className={`${INPUT} w-24 py-1.5 text-center`}
              />
            </label>
          </div>
        </div>

        <div>
          <SongAttachEditor
            songId={songId}
            songTitle={title.trim() || existing?.title || ""}
            keys={sortKeys(keys)}
            className="space-y-4"
            sectionClassName={CARD}
          />
          <p className="mt-2 px-1 text-xs text-slate-400 dark:text-slate-500">
            {editing
              ? "유튜브 링크와 악보는 바로 저장돼요. 취소해도 남아요."
              : "취소하면 유튜브 링크와 악보도 함께 지워져요."}
          </p>
        </div>
      </div>

      {editing && existing && userSong && (
        <button
          onClick={() => {
            if (confirm("이 곡을 삭제할까요?")) {
              removeSong(existing.id);
              // skip the deleted song's own page too (back would show "곡을 찾을
              // 수 없습니다"): return to wherever it was opened from
              if (fromConti && historyIdx() >= 1) navigate(-1);
              else if (historyIdx() >= 2) navigate(-2);
              else navigate("/browse", { replace: true });
            }
          }}
          className="mt-6 w-full rounded-lg border border-rose-200 py-2.5 text-sm font-semibold text-rose-500 dark:border-rose-500/30"
        >
          곡 삭제
        </button>
      )}

      {editing && existing && !userSong && isOverridden(existing.id) && (
        <button
          onClick={() => {
            if (confirm("수정 내용을 지우고 원래대로 되돌릴까요?")) {
              resetOverride(existing.id);
              backToSong(existing.id);
            }
          }}
          className="mt-6 w-full rounded-lg border border-slate-200 py-2.5 text-sm font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-300"
        >
          원래대로 되돌리기
        </button>
      )}

    </div>
  );
}

const CARD = "rounded-2xl border border-slate-200 p-4 dark:border-slate-800";
const LABEL = "text-sm font-bold text-slate-700 dark:text-slate-200";
const INPUT =
  "rounded-lg border border-slate-200 bg-white px-3 text-base text-slate-900 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100";
const Label = ({ children }: { children: string }) => <span className={`mb-2 block ${LABEL}`}>{children}</span>;
