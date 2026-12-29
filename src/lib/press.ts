// A field that loses focus because something else was pressed often changes the
// page (a row grows, an empty box goes away). Done right away, whatever is being
// pressed moves out from under the pointer and the press lands on something else
// — so it waits until that press, and its click, are over.
let pressing = false; // a mouse press, or the one a tap turns into
if (typeof window !== "undefined") {
  window.addEventListener("mousedown", () => (pressing = true), true);
  window.addEventListener("mouseup", () => (pressing = false), true);
}

/** Run `fn` once the press going on now is over; at once when there is none. */
export function afterPress(fn: () => void) {
  if (pressing) window.addEventListener("mouseup", () => setTimeout(fn, 0), { once: true });
  else fn();
}
