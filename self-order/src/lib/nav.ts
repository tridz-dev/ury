/**
 * Full page navigation, kept behind a function so tests can replace it. The
 * app web view needs a real page load (not a client-side route change) for the
 * order success page.
 */
export const nav = {
  load(url: string) {
    window.location.assign(url)
  },
  /** Replace the query string without reloading or adding a history entry. */
  replaceSearch(search: string) {
    window.history.replaceState(null, '', `${window.location.pathname}${search}`)
  },
}
