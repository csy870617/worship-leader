// Per-user cloud sync with document-level Last-Write-Wins.
//
// A small sync record { uid, at, dirty } is kept in localStorage:
//   • at    = updatedAt of the cloud doc this device last synced with
//   • dirty = local has un-pushed changes since then
// plus a hash record of that synced data (see merge3). When another device has
// written in the meantime, both sides' changes since then are merged; every
// push reads the cloud doc first, so it can't overwrite an unseen edit.
//
// On login we compare the cloud doc's updatedAt against `at` to decide who wins,
// so deletions made on one device propagate to others (no union-resurrection).
// First-ever login on a device unions (to preserve pre-login local data); an
// account switch takes the cloud as truth (no cross-account contamination).
import { doc, getDoc, onSnapshot, runTransaction } from "firebase/firestore";
import type { User } from "firebase/auth";
import { db, onAuth } from "./firebase";
import type { Song } from "../types";
import {
  getHiddenIds,
  getOverrides,
  getUserSongs,
  setHiddenIds,
  setOverrides,
  setUserSongs,
  subscribeCatalog,
} from "./catalog";
import {
  getFavoriteIds,
  setFavoriteIds,
  subscribeFavorites,
} from "./useFavorites";
import {
  getContiState,
  setContiState,
  subscribeConti,
  type Conti,
  type ContiItem,
} from "./useConti";
import {
  getHistoryMap,
  setHistoryMap,
  subscribeHistory,
} from "./useHistory";
import {
  getSongAttachStore,
  setSongAttachStore,
  subscribeSongAttach,
  type SongAttach,
} from "./songAttach";
import { mergeAttach } from "./mergeAttach";
import { hashTree, merge3, type HashTree } from "./merge3";

interface CloudDoc {
  userSongs: Song[];
  favorites: string[];
  contis: Conti[];
  activeContiId: string;
  history: Record<string, string>;
  hidden: string[];
  overrides: Record<string, Partial<Song>>;
  songAttach: Record<string, SongAttach>;
  updatedAt: number;
}
type LocalSnapshot = Omit<CloudDoc, "updatedAt">;

// read conti collection from a doc, migrating the old single-conti shape
function readContis(d: any): { contis: Conti[]; activeContiId: string } {
  if (Array.isArray(d?.contis)) {
    return { contis: d.contis, activeContiId: d.activeContiId ?? d.contis[0]?.id ?? "" };
  }
  if (Array.isArray(d?.conti)) {
    const c: Conti = { id: "c_legacy", name: "콘티 1", items: d.conti as ContiItem[] };
    return { contis: [c], activeContiId: c.id };
  }
  return { contis: [], activeContiId: "" };
}

function snapshotLocal(): LocalSnapshot {
  const cs = getContiState();
  return {
    userSongs: getUserSongs(),
    favorites: getFavoriteIds(),
    contis: cs.contis,
    activeContiId: cs.activeId,
    history: getHistoryMap(),
    hidden: getHiddenIds(),
    overrides: getOverrides(),
    songAttach: getSongAttachStore(),
  };
}

/** Union merge — used for the first login (preserve local + remote) and for
 *  conflicts. `firstSync`: this device has never synced, so its untouched
 *  default conti ("콘티 1", nothing in it) is not real data. */
function mergeUnion(local: LocalSnapshot, remote: Partial<CloudDoc>, firstSync = false): LocalSnapshot {
  const byId = new Map<string, Song>();
  for (const s of remote.userSongs ?? []) byId.set(s.id, s);
  for (const s of local.userSongs) byId.set(s.id, s);

  const favorites = [...new Set([...(remote.favorites ?? []), ...local.favorites])];
  const hidden = [...new Set([...(remote.hidden ?? []), ...local.hidden])];

  const history: Record<string, string> = { ...(remote.history ?? {}) };
  for (const [id, date] of Object.entries(local.history)) {
    const cur = history[id];
    if (!cur || date > cur) history[id] = date;
  }

  // overrides: union by song id (local wins on conflict)
  const overrides = { ...(remote.overrides ?? {}), ...local.overrides };
  // song attachments: field-level union so a memo/송폼/sheet present on only one
  // device is never erased by a stale copy from the other (see mergeAttach)
  const songAttach = mergeAttach(local.songAttach, remote.songAttach ?? {});

  // contis: union by id (local wins); prefer local active selection
  const lc = readContis(local);
  const rc = readContis(remote);
  // A new device always starts with an empty "콘티 1" under a fresh id. Unioned
  // in, it was added to the account on every new device/browser and — being the
  // local active one — replaced the user's real conti on screen. Drop it when
  // the account already has contis.
  const remoteIds = new Set(rc.contis.map((c) => c.id));
  const localContis =
    firstSync && rc.contis.length
      ? lc.contis.filter((c) => remoteIds.has(c.id) || (c.items?.length ?? 0) > 0 || !!c.note)
      : lc.contis;
  const cById = new Map<string, Conti>();
  for (const c of rc.contis) cById.set(c.id, c);
  for (const c of localContis) cById.set(c.id, c);
  const contis = [...cById.values()];
  const localActive = localContis.some((c) => c.id === lc.activeContiId) ? lc.activeContiId : "";
  const activeContiId = localActive || rc.activeContiId || contis[0]?.id || "";

  return { userSongs: [...byId.values()], favorites, contis, activeContiId, history, hidden, overrides, songAttach };
}

// ---- sync meta (per device) ----
const META = "wl.sync";
interface SyncMeta {
  uid: string;
  at: number;
  dirty: boolean;
}
// read once, then kept in memory: another open tab writes the same localStorage
// keys, and its stamp says nothing about the data THIS tab is holding
let meta: SyncMeta | null | undefined;
let base: HashTree | undefined;
const BASE = "wl.syncBase";
function readLS(key: string): any {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}
function getMeta(): SyncMeta | null {
  if (meta === undefined) {
    const o = readLS(META);
    meta = o && typeof o.uid === "string" ? (o as SyncMeta) : null;
    const b = readLS(BASE);
    // only usable when it's the record of exactly that synced version
    if (meta && b && b.uid === meta.uid && b.at === meta.at) base = b.tree;
  }
  return meta;
}
/** `synced`: the cloud data of version `at`; omit to leave the record as it is. */
function saveMeta(uid: string, at: number, dirty: boolean, synced?: LocalSnapshot) {
  if (meta?.uid !== uid) base = undefined; // another account's record
  meta = { uid, at, dirty };
  try {
    if (synced) {
      base = hashTree(synced);
      localStorage.setItem(BASE, JSON.stringify({ uid, at, tree: base }));
    }
    localStorage.setItem(META, JSON.stringify(meta));
  } catch (e) {
    console.warn("[sync] meta persist failed", e);
  }
}
function markDirty() {
  const m = getMeta();
  if (m && !m.dirty) saveMeta(m.uid, m.at, true);
}

/** A cloud doc in the shape of a local snapshot. */
function fromCloud(d: Partial<CloudDoc>): LocalSnapshot {
  return clean({
    userSongs: d.userSongs ?? [],
    favorites: d.favorites ?? [],
    ...readContis(d),
    history: d.history ?? {},
    hidden: d.hidden ?? [],
    overrides: d.overrides ?? {},
    songAttach: d.songAttach ?? {},
  });
}
/** This device's data with what other devices changed since the last sync. */
function combine(local: LocalSnapshot, remote: LocalSnapshot): LocalSnapshot {
  return base ? merge3(local, remote, base) : mergeUnion(local, remote);
}

// ---- runtime state ----
let applyingRemote = false;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let currentUser: User | null = null;
let unsubscribeDoc: (() => void) | null = null;
// true once this login's first reconcile with the cloud has finished. Until
// then a local edit must not push: a full-replace write of the not-yet-merged
// local state would overwrite whatever other devices saved (and an offline
// start whose first read failed would do exactly that once back online).
let ready = false;
// bumped on every local edit, so a push can tell whether more edits arrived
// while it was in flight (and must not mark them as already pushed)
let localSeq = 0;

// one-time data changes wait until this session's starting data is in place;
// run on stale local data they'd be merged over what another device already did
let settled = false;
const onSettled: (() => void)[] = [];
function settle() {
  if (settled) return;
  settled = true;
  onSettled.splice(0).forEach((cb) => cb());
}
/** Run `cb` once the starting data is in place: after the first cloud
 *  reconcile when signed in, right away when signed out or sync is off. */
export function whenSynced(cb: () => void) {
  if (settled) cb();
  else onSettled.push(cb);
}

const userRef = (uid: string) => doc(db!, "users", uid);

// strip undefined / non-plain values so Firestore never rejects the whole write
function clean<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

// versions this tab wrote or already took in; they can still arrive afterwards
const seen = new Set<number>();
let arrived: { uid: string; remote: CloudDoc } | null = null;

/** Another device (or tab) saved a new version. */
function onRemote(uid: string, remote: CloudDoc) {
  const m = getMeta();
  if (!m || m.uid !== uid || currentUser?.uid !== uid) return;
  // any stamp other than the one this device last wrote/applied means
  // another device wrote. Not ">": stamps come from each device's own clock,
  // so a device whose clock runs ahead would ignore everyone else's edits
  if (remote.updatedAt === m.at || seen.has(remote.updatedAt)) return;
  const theirs = fromCloud(remote);
  seen.add(remote.updatedAt);
  if (m.dirty) {
    // un-pushed edits here → keep both sides' changes and push the result
    applyDoc(combine(clean(snapshotLocal()), theirs));
    saveMeta(uid, remote.updatedAt, true, theirs);
    schedulePush();
  } else {
    // no local edits → accept the newer remote (deletions land)
    applyDoc(theirs);
    saveMeta(uid, remote.updatedAt, false, theirs);
  }
}

// live-apply remote changes pushed from another device
function startLiveListener(uid: string) {
  unsubscribeDoc?.();
  unsubscribeDoc = onSnapshot(
    userRef(uid),
    (snap) => {
      if (!currentUser || currentUser.uid !== uid) return;
      if (snap.metadata.hasPendingWrites) return; // our own un-acked write echoing back
      if (!snap.exists()) return;
      const remote = snap.data() as CloudDoc;
      // mid-push: look at it once the push has settled what the cloud holds
      if (pushing) arrived = { uid, remote };
      else onRemote(uid, remote);
    },
    (e) => console.warn("[sync] live listener error", e)
  );
}

function applyDoc(d: Partial<CloudDoc> | LocalSnapshot) {
  applyingRemote = true;
  // a setter can throw (e.g. localStorage quota); finally guarantees the flag
  // resets, otherwise every later local edit would be silently ignored
  try {
    setUserSongs(d.userSongs ?? []);
    setFavoriteIds(d.favorites ?? []);
    const rc = readContis(d);
    setContiState({ contis: rc.contis, activeId: rc.activeContiId });
    setHistoryMap(d.history ?? {});
    setHiddenIds(d.hidden ?? []);
    setOverrides(d.overrides ?? {});
    setSongAttachStore(d.songAttach ?? {});
  } finally {
    applyingRemote = false;
  }
}

let pushing = false;
let retryMs = 10_000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
async function pushNow() {
  if (!db || !currentUser) return;
  if (pushing) return; // a dirty rest is pushed when the running one is done
  pushing = true;
  const uid = currentUser.uid;
  const seq = localSeq;
  const local: LocalSnapshot = clean(snapshotLocal());
  const at = getMeta()?.at;
  let failed = false;
  try {
    const { merged, updatedAt, read } = await runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef(uid));
      const remote = snap.exists() ? (snap.data() as CloudDoc) : null;
      const merged = remote && remote.updatedAt !== at ? combine(local, fromCloud(remote)) : local;
      let updatedAt = Date.now();
      if (updatedAt === remote?.updatedAt) updatedAt++; // versions must differ
      tx.set(userRef(uid), clean({ ...merged, updatedAt })); // full replace → deletions propagate
      return { merged, updatedAt, read: remote?.updatedAt };
    });
    if (currentUser?.uid === uid) {
      if (read !== undefined) seen.add(read);
      seen.add(updatedAt);
      // take in what other devices had added, under any edit made meanwhile
      if (merged !== local) applyDoc(merge3(clean(snapshotLocal()), merged, hashTree(local)));
      // edits made while this write was in flight aren't in it: stay dirty so
      // they are still pushed (a quick close would otherwise drop them)
      saveMeta(uid, updatedAt, localSeq !== seq, clean(merged));
    }
    retryMs = 10_000;
  } catch (e) {
    // offline, mostly. The edits stay marked dirty: tried again when back
    // online, when the app is opened or hidden, and every so often
    failed = true;
    console.warn("[sync] push failed", e);
  } finally {
    pushing = false;
  }
  if (arrived) {
    const a = arrived;
    arrived = null;
    onRemote(a.uid, a.remote);
  }
  if (!getMeta()?.dirty) return;
  if (!failed) schedulePush();
  else {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(flush, retryMs);
    retryMs = Math.min(retryMs * 2, 300_000);
  }
}

function schedulePush() {
  if (!currentUser || !ready) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(pushNow, 800);
}

/** Push any pending local changes immediately (e.g. when the app is backgrounded). */
function flush() {
  if (!currentUser || !ready) return;
  const m = getMeta();
  if (!m || !m.dirty) return; // nothing un-pushed
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  void pushNow();
}

function onLocalChange() {
  if (applyingRemote) return;
  localSeq++;
  markDirty();
  schedulePush();
}

let reconciling = false;
async function onLogin(user: User) {
  currentUser = user;
  if (!db || reconciling) return;
  ready = false;
  reconciling = true;
  try {
    const snap = await getDoc(userRef(user.uid));
    if (currentUser?.uid !== user.uid) return; // auth changed during await

    const remote = snap.exists() ? (snap.data() as CloudDoc) : null;
    const meta = getMeta();

    if (!remote && meta && meta.uid !== user.uid) {
      // a different account used this device and this one has no cloud data
      // yet: what's here is the previous account's (safe in ITS cloud doc).
      // Seeding would copy it into this account — start this one empty instead.
      applyDoc({});
      saveMeta(user.uid, 0, false, fromCloud({}));
    } else if (!remote) {
      // mark dirty before pushing so a failed/offline push doesn't leave sync
      // meta permanently unset (which would silently disable dirty-tracking)
      if (!meta) saveMeta(user.uid, 0, true);
      await pushNow(); // seed the cloud from local
    } else if (!meta) {
      // first sync ever on this device → union so pre-login local survives
      saveMeta(user.uid, 0, true);
      applyDoc(mergeUnion(snapshotLocal(), remote, true));
      saveMeta(user.uid, remote.updatedAt, true, fromCloud(remote));
      await pushNow();
    } else if (meta.uid !== user.uid) {
      // different account on this device → take cloud as truth
      applyDoc(remote);
      saveMeta(user.uid, remote.updatedAt, false, fromCloud(remote));
    } else if (remote.updatedAt !== meta.at) {
      // same user returning, and another device wrote since (see the live
      // listener on why this isn't a ">" clock comparison)
      if (meta.dirty) {
        // both sides changed → keep both sides' changes
        const theirs = fromCloud(remote);
        applyDoc(combine(clean(snapshotLocal()), theirs));
        saveMeta(user.uid, remote.updatedAt, true, theirs);
        await pushNow();
      } else {
        // remote is newer and we have no local edits → accept it (deletions land)
        applyDoc(remote);
        saveMeta(user.uid, remote.updatedAt, false, fromCloud(remote));
      }
    } else if (meta.dirty) {
      await pushNow(); // our local edits win
    } else {
      saveMeta(user.uid, remote.updatedAt, false, fromCloud(remote)); // already in sync
    }
    // keep pulling changes other devices make while this one stays open
    if (currentUser?.uid === user.uid) {
      startLiveListener(user.uid);
      ready = true;
      // edits made while reconciling were held back — send them now
      if (getMeta()?.dirty) schedulePush();
      settle();
    }
  } catch (e) {
    // stays not-ready (no pushes) — retried when back online / visible
    console.warn("[sync] initial sync failed", e);
    applyingRemote = false;
  } finally {
    reconciling = false;
    // the account changed while we were reconciling the previous one
    if (currentUser && currentUser.uid !== user.uid && !ready) void onLogin(currentUser);
  }
}

/** Retry a first reconcile that failed (e.g. the app was opened offline). */
function retryLogin() {
  if (currentUser && !ready && !reconciling) void onLogin(currentUser);
}

function onLogout() {
  currentUser = null;
  ready = false;
  settle(); // signed out: the local data is the starting data
  unsubscribeDoc?.();
  unsubscribeDoc = null;
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
}

let started = false;
/** Call once at app startup. No-op when Firebase isn't configured. */
export function initSync() {
  if (!db) {
    settle(); // no cloud: the local data is all there is
    return;
  }
  if (started) return;
  started = true;
  // a single always-on watcher: record local edits (dirty) and push when logged in
  subscribeCatalog(onLocalChange);
  subscribeFavorites(onLocalChange);
  subscribeConti(onLocalChange);
  subscribeHistory(onLocalChange);
  subscribeSongAttach(onLocalChange);

  // flush pending changes promptly when the app is hidden/closed so a quick
  // edit-then-close doesn't wait until the next login to reach the cloud
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
    else {
      retryLogin();
      flush();
    }
  });
  window.addEventListener("pagehide", flush);
  window.addEventListener("online", () => {
    retryLogin();
    flush();
  });

  onAuth((user) => {
    if (user) onLogin(user);
    else onLogout();
  });
}
