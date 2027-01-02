// Three-way merge for cloud sync: with a record of what both sides last agreed
// on, a change made on one device only is taken as it is (deletions too), and
// two devices' changes to different things are both kept. Without that record
// there's no telling "deleted here" from "added there".
//
// The record is a tree of short hashes instead of a copy of the data: sheet
// drawings can run to hundreds of KB, and localStorage is shared by every app
// on this domain.

/** Hash of a value; one with children also has the hash of each, in order. */
export type HashTree = string | [string, [string, HashTree][]];

// key order never matters (Firestore returns keys sorted), undefined = absent
function canon(v: any): string {
  if (Array.isArray(v)) return "[" + v.map((x) => canon(x ?? null)).join(",") + "]";
  if (v && typeof v === "object") {
    const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
  }
  return JSON.stringify(v ?? null);
}
// cyrb53
function hash(s: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

const isObj = (v: any) => !!v && typeof v === "object" && !Array.isArray(v);
/** A list whose entries can be told apart: unique strings, or objects with a
 *  unique `id`. Anything else (pen strokes, text boxes…) is taken whole. */
function listKeys(v: any): string[] | null {
  if (!Array.isArray(v)) return null;
  const keys = v.map((x) => (typeof x === "string" ? x : isObj(x) && typeof x.id === "string" ? x.id : null));
  return keys.every((k) => k !== null) && new Set(keys).size === keys.length ? (keys as string[]) : null;
}
function children(v: any): Map<string, any> | null {
  if (isObj(v)) return new Map(Object.entries(v).filter(([, x]) => x !== undefined));
  const keys = listKeys(v);
  return keys && new Map(keys.map((k, i) => [k, v[i]]));
}

export function hashTree(v: any): HashTree {
  const h = hash(canon(v));
  const kids = children(v);
  if (!kids) return h;
  const c: [string, HashTree][] = [];
  for (const [k, x] of kids) c.push([k, hashTree(x)]);
  return [h, c];
}
const hashOf = (b: HashTree | undefined) => (typeof b === "string" ? b : b?.[0]);
const kidsOf = (b: HashTree | undefined) => new Map(b && typeof b !== "string" ? b[1] : []);

const DATE = /^\d{4}-\d\d-\d\d/;

/** Merge `local` and `remote`, which both started from `base`. Where both
 *  changed the very same value: an edit beats a deletion, the later of two
 *  dates wins, otherwise the local one is kept. */
export function merge3(local: any, remote: any, base: HashTree | undefined): any {
  const hl = local === undefined ? undefined : hash(canon(local));
  const hr = remote === undefined ? undefined : hash(canon(remote));
  const hb = hashOf(base);
  if (hl === hr || hr === hb) return local;
  if (hl === hb) return remote;
  if (local === undefined) return remote;
  if (remote === undefined) return local;
  if (typeof local === "string" && typeof remote === "string" && DATE.test(local) && DATE.test(remote))
    return remote > local ? remote : local;

  const lk = Array.isArray(local) === Array.isArray(remote) ? children(local) : null;
  const rk = lk && children(remote);
  if (!lk || !rk) return local;
  const bk = kidsOf(base);
  const merged = new Map<string, any>();
  for (const k of new Set([...lk.keys(), ...rk.keys()])) {
    const v = merge3(lk.get(k), rk.get(k), bk.get(k));
    if (v !== undefined) merged.set(k, v);
  }
  if (!Array.isArray(local)) return Object.fromEntries(merged);
  return mergeOrder([...lk.keys()], [...rk.keys()], [...bk.keys()], merged).map((k) => merged.get(k));
}

/** List order: the side that rearranged it decides (local if both did), and
 *  what only the other side has goes in after the entry it followed there. */
function mergeOrder(l: string[], r: string[], base: string[], merged: Map<string, any>): string[] {
  const rearranged = (side: string[]) => {
    const inBase = new Set(base);
    const inSide = new Set(side);
    const a = side.filter((k) => inBase.has(k));
    const b = base.filter((k) => inSide.has(k));
    return a.some((k, i) => k !== b[i]);
  };
  const [first, second] = base.length && !rearranged(l) && rearranged(r) ? [r, l] : [l, r];
  const out = first.filter((k) => merged.has(k));
  const have = new Set(out);
  second.forEach((k, i) => {
    if (have.has(k) || !merged.has(k)) return;
    let at = -1;
    for (let j = i - 1; j >= 0 && at < 0; j--) at = out.indexOf(second[j]);
    // one added at the end stays at the end, whatever the new order is
    if (i === second.length - 1) at = out.length - 1;
    out.splice(at + 1, 0, k);
    have.add(k);
  });
  return out;
}
