// Copy a song's sheets onto another song (used by 곡 복제). Every sheet gets
// its own new file — two songs sharing one file would both lose it when it is
// deleted from either — together with its key tag, text, pen strokes and the
// kept original behind a crop (so 원본으로 되돌리기 works on the copy too).
import { getSongById } from "./catalog";
import { loadSheet, removeSheetEverywhere, saveSheetDataUrl } from "./attachments";
import {
  addSongSheet,
  getSongAttach,
  setSongSheetDraws,
  setSongSheetOrigin,
  setSongSheetTexts,
} from "./songAttach";

/** Copies in order, one after another; returns how many could not be copied
 *  (a sheet whose image isn't on this device and can't be fetched quietly). */
export async function copySongSheets(fromId: string, toId: string, title: string): Promise<number> {
  const a = getSongAttach(fromId);
  let failed = 0;
  for (const aid of a?.sheets ?? []) {
    try {
      const data = await loadSheet(aid);
      if (!data) {
        failed++;
        continue;
      }
      const newAid = await saveSheetDataUrl(data, title);
      // the copy was deleted while this was saving: don't leave the file behind
      if (!getSongById(toId)) {
        removeSheetEverywhere(newAid);
        return failed;
      }
      addSongSheet(toId, newAid, a!.sheetKeys?.[aid] ?? null);
      const texts = a!.sheetTexts?.[aid];
      if (texts?.length) setSongSheetTexts(toId, newAid, texts);
      const draws = a!.sheetDraws?.[aid];
      if (draws?.length) setSongSheetDraws(toId, newAid, draws);
      const origin = a!.sheetOrigins?.[aid];
      if (origin) {
        // without its original the copy is still fine, just not restorable
        const odata = await loadSheet(origin.aid);
        if (odata) {
          const newOrigin = await saveSheetDataUrl(odata, title);
          setSongSheetOrigin(toId, newAid, { ...origin, aid: newOrigin });
        }
      }
    } catch {
      failed++;
    }
  }
  return failed;
}
