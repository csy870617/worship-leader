import { setContiForm, type ContiItem } from "../lib/useConti";

/** Switches a song's 송폼 between the song's own (shared by every conti) and one
 *  kept for this conti alone. Turning it on starts from what's shown now;
 *  turning it off goes back to the song's. */
export default function FormScopeButton({ item, songForm }: { item: ContiItem; songForm: string }) {
  const own = item.form != null;
  const toggle = () => {
    if (!own) return setContiForm(item.id, songForm);
    if (
      item.form !== songForm &&
      !confirm("이 콘티에서 고친 송폼을 지우고, 곡에 저장된 송폼으로 되돌릴까요?")
    )
      return;
    setContiForm(item.id, null);
  };
  return (
    <button
      // part of the 송폼 field's toolbar: tapping it keeps the field active
      data-form-scope
      onPointerDown={(e) => e.preventDefault()}
      onClick={toggle}
      aria-pressed={own}
      title={own ? "이 콘티에만 적용되는 송폼이에요. 누르면 곡의 송폼으로 되돌려요" : "누르고 고치면 이 콘티의 송폼만 바뀌어요"}
      className={
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold " +
        (own
          ? "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300"
          : "bg-white text-slate-500 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700")
      }
    >
      {own ? "✓ 이 콘티만" : "이 콘티만 수정"}
    </button>
  );
}
