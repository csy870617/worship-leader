import { useEffect, useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { data, matchesTitle, normalize, sortKo } from "../data";
import { useSongs } from "../lib/catalog";
import { TEMPO_LABEL, type Song } from "../types";
import { useHistory } from "../lib/useHistory";
import { KEY_CHOICES } from "../lib/keys";
import { setLastBrowse } from "../lib/browseState";
import ChipRow from "../components/ChipRow";
import SongList from "../components/SongList";

type Axis = "cat" | "key" | "theme" | "tempo";
const AXES: { value: Axis; label: string }[] = [
  { value: "cat", label: "분류" },
  { value: "tempo", label: "템포" },
  { value: "key", label: "코드" },
  { value: "theme", label: "주제" },
];

// which URL param holds each axis's selected value
const PARAM: Record<Axis, string> = { cat: "cat", key: "key", theme: "theme", tempo: "tempo" };

// 분류(category) options — 찬송가 / CCM, multi-select
const CAT_OPTIONS = [
  { value: "hymn", label: "찬송가" },
  { value: "ccm", label: "CCM" },
];
const CAT_LABEL: Record<string, string> = { hymn: "찬송가", ccm: "CCM" };
// axes that allow picking multiple values at once (분류는 전체 칩이 있어 단일 선택)
const MULTI_AXES = new Set(["tempo"]);

// Code filter groups a flat with its natural (Db+D, Eb+E, Ab+A, Bb+B); the sharp
// and minor keys a song can also be saved in (C#, F#, Am, Bm) go under their
// letter too — without a chip, such a song never showed up under any of them.
const KEY_GROUPS = ["C", "D", "E", "F", "G", "A", "B"];
const KEY_MEMBERS: Record<string, string[]> = {
  C: ["C", "C#"],
  D: ["Db", "D"],
  E: ["Eb", "E"],
  F: ["F", "F#"],
  A: ["Ab", "A", "Am"],
  B: ["Bb", "B", "Bm"],
};
const keyMembers = (group: string) => KEY_MEMBERS[group] ?? [group];

// rank a song by its lowest key using the chip order (C, D, Eb, …)
const KEY_ORDER = new Map(KEY_CHOICES.map((k, i) => [k, i]));
const keyRank = (s: Song) =>
  s.keys.length ? Math.min(...s.keys.map((k) => KEY_ORDER.get(k) ?? 99)) : 99;

export default function Browse() {
  const [params, setParams] = useSearchParams();
  const axis = (params.get("axis") as Axis) || "cat";
  const sort = params.get("sort") || "title";
  const q = params.get("q") ?? "";
  const list = (name: string) => (params.get(name) ?? "").split(",").filter(Boolean);
  const selCats = list("cat");
  const selKeys = list("key");
  const selThemes = list("theme");
  const selTempos = list("tempo");
  const { history } = useHistory();
  const { songs, hiddenCount } = useSongs();

  // remember the current filters so returning to 둘러보기 restores them
  useEffect(() => {
    const qs = params.toString();
    setLastBrowse(qs ? `/browse?${qs}` : "/browse");
  }, [params]);

  const options = useMemo(() => {
    if (axis === "cat") return CAT_OPTIONS;
    if (axis === "key") return KEY_GROUPS.map((k) => ({ value: k, label: k }));
    if (axis === "theme") return data.themes.map((t) => ({ value: t, label: t }));
    return data.tempos.map((t) => ({ value: t, label: TEMPO_LABEL[t] }));
  }, [axis]);

  // OR within each axis, AND across axes
  const filtered = useMemo(() => {
    let arr: Song[] = songs;
    // 분류 필터: 찬송가/CCM 중 하나만 고르면 그쪽만, 둘 다(또는 미선택)면 전체
    const wantHymn = selCats.includes("hymn");
    const wantCcm = selCats.includes("ccm");
    if (wantHymn !== wantCcm) arr = arr.filter((s) => (wantHymn ? s.isHymn : !s.isHymn));
    const nq = normalize(q);
    if (nq) {
      arr = arr.filter((s) => matchesTitle(s, nq));
    }
    if (selKeys.length) {
      const wanted = new Set(selKeys.flatMap(keyMembers));
      arr = arr.filter((s) => s.keys.some((k) => wanted.has(k)));
    }
    if (selTempos.length) arr = arr.filter((s) => s.tempos.some((t) => selTempos.includes(t)));
    if (selThemes.length) arr = arr.filter((s) => s.themes.some((t) => selThemes.includes(t)));
    arr = [...arr];
    if (sort === "recent") {
      arr.sort((a, b) => {
        const da = history[a.id] ?? "";
        const db = history[b.id] ?? "";
        if (da === db) return sortKo(a, b);
        return db.localeCompare(da);
      });
    } else if (sort === "key") {
      arr.sort((a, b) => keyRank(a) - keyRank(b) || sortKo(a, b));
    } else {
      arr.sort(sortKo);
    }
    return arr;
  }, [songs, params, sort, history]);

  const patch = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v == null) p.delete(k);
      else p.set(k, v);
    }
    setParams(p, { replace: true });
  };

  // toggle a value inside an axis — 템포만 다중 선택, 나머지(분류·코드·주제)는 단일 선택
  const toggleVal = (name: string, value: string) => {
    const cur = list(name);
    let next: string[];
    if (MULTI_AXES.has(name)) {
      next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
    } else {
      next = cur.includes(value) ? [] : [value]; // pick one, or clear if re-tapped
    }
    patch({ [name]: next.length ? next.join(",") : null });
  };

  // active-filter summary pills (one per selected value)
  const pills: { axis: Axis; value: string; label: string }[] = [];
  selCats.forEach((v) => pills.push({ axis: "cat", value: v, label: CAT_LABEL[v] ?? v }));
  selKeys.forEach((v) => pills.push({ axis: "key", value: v, label: v }));
  selTempos.forEach((v) =>
    pills.push({ axis: "tempo", value: v, label: TEMPO_LABEL[v as keyof typeof TEMPO_LABEL] ?? v })
  );
  selThemes.forEach((v) => pills.push({ axis: "theme", value: v, label: v }));

  const otherPills = pills.filter((f) => f.axis !== axis);

  const activeValues =
    axis === "cat" ? selCats : axis === "key" ? selKeys : axis === "theme" ? selThemes : selTempos;

  return (
    <div>
      <div className="sticky top-14 md:top-0 z-10 space-y-3 bg-white/95 px-4 pt-1 backdrop-blur md:pt-4 dark:bg-slate-900/95">
        {/* narrow phones: search wraps to its own line instead of sliding under the sort menu */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 min-[480px]:flex-nowrap">
          {/* axis selector (which chip row to show) */}
          <div className="flex shrink-0 gap-4">
            {AXES.map((a) => (
              <button
                key={a.value}
                onClick={() => patch({ axis: a.value })}
                className={`border-b-2 px-0.5 pb-1.5 pt-1 text-[15px] font-semibold transition ${
                  axis === a.value
                    ? "border-indigo-600 text-slate-900 dark:border-indigo-400 dark:text-slate-50"
                    : "border-transparent text-slate-400 dark:text-slate-500"
                }`}
              >
                {a.label}
              </button>
            ))}
          </div>
          {/* quick title search (between the axis chips and the sort menu) */}
          <div className="relative -order-1 min-w-0 flex-1 basis-full min-[480px]:order-none min-[480px]:basis-auto">
            <svg className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
              <path fillRule="evenodd" d="M9 3.5a5.5 5.5 0 1 0 3.4 9.82l3.64 3.64a.75.75 0 1 0 1.06-1.06l-3.64-3.64A5.5 5.5 0 0 0 9 3.5ZM5 9a4 4 0 1 1 8 0 4 4 0 0 1-8 0Z" clipRule="evenodd" />
            </svg>
            <input
              value={q}
              onChange={(e) => patch({ q: e.target.value || null })}
              inputMode="search"
              placeholder="찬양 검색"
              className="w-full rounded-full border border-transparent bg-slate-100 py-2 pl-9 pr-8 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white dark:bg-slate-800 dark:text-slate-100 dark:focus:bg-slate-900"
            />
            {q && (
              <button onClick={() => patch({ q: null })} aria-label="지우기" className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-slate-400 active:bg-slate-100 dark:active:bg-slate-700">
                <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden><path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" /></svg>
              </button>
            )}
          </div>
          {/* sort */}
          <select
            value={sort}
            onChange={(e) => patch({ sort: e.target.value })}
            aria-label="정렬"
            className="ml-auto shrink-0 rounded-lg bg-white py-1 text-right text-[13px] text-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 dark:bg-slate-900 dark:text-slate-400"
          >
            <option value="key">코드순</option>
            <option value="title">가나다순</option>
            <option value="recent">최근 사용순</option>
          </select>
        </div>

        <ChipRow
          options={options}
          active={activeValues}
          onToggle={(v) => toggleVal(PARAM[axis], v)}
          onClear={() => patch({ [PARAM[axis]]: null })}
        />

        {/* filters picked under the other tabs (this tab's own show as its lit chips) */}
        {otherPills.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pb-2">
            {otherPills.map((f) => (
              <button
                key={`${f.axis}:${f.value}`}
                onClick={() => toggleVal(PARAM[f.axis], f.value)}
                className="inline-flex items-center gap-1 rounded-full bg-indigo-50 py-1 pl-2.5 pr-2 text-xs font-semibold text-indigo-600 dark:bg-indigo-400/15 dark:text-indigo-300"
              >
                {f.label}
                <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                </svg>
              </button>
            ))}
            {pills.length > 1 && (
              <button
                onClick={() => patch({ cat: null, key: null, theme: null, tempo: null })}
                className="text-xs font-medium text-slate-400 underline dark:text-slate-500"
              >
                전체 해제
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between px-4 pb-1 pt-1 text-xs text-slate-400 dark:text-slate-500">
        <span>
          {[q.trim() && `"${q.trim()}"`, ...pills.map((f) => f.label)].filter(Boolean).join(" · ") || "전체"} ·{" "}
          {filtered.length}곡
        </span>
        {hiddenCount > 0 && (
          <Link to="/hidden" className="font-medium text-slate-400 underline-offset-2 hover:underline dark:text-slate-500">
            숨긴 곡 {hiddenCount} 관리
          </Link>
        )}
      </div>
      <SongList songs={filtered} />
    </div>
  );
}
