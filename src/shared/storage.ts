/**
 * Browser storage that may not be there: a private window, blocked site data or a sandboxed frame makes
 * localStorage and sessionStorage throw, and so does merely reading `localStorage` in some browsers. Every use goes
 * through tryStorage with a function, so the access itself (and anything else the function does, such as JSON.parse
 * of what was stored) is inside the catch. Remembering a choice is always a convenience: on any error the caller gets
 * its fallback.
 *
 *   tryStorage(() => localStorage.getItem(KEY), null)
 *   tryStorage(() => localStorage.setItem(KEY, value), undefined)
 *
 * No DOM of its own; the viewer, the admin page and the editor may all use it.
 */
export function tryStorage<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}
