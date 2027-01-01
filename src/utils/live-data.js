/**
 * Keeps a screen current when teams, schools, events, or scores change on this
 * device or another one.
 */

import { watchChanges } from './leaderboard-api.js'

// Long enough to fold a burst (one admin action can write several docs).
const SETTLE_MS = 250

/**
 * Call `onChange(changed)` after the named data changes, where `changed` is a
 * Set of names. Stops by itself on the next route change, or once `host` has
 * left the page.
 *
 * @param {HTMLElement} host
 * @param {Array<'teams'|'schools'|'events'|'scores'>} names
 * @param {(changed: Set<string>) => void} onChange
 * @returns {() => void} stop early
 */
export function watchWhileShown(host, names, onChange) {
  let changed = new Set()
  let timer = 0
  let wasShown = false
  let stopped = false

  const unwatch = watchChanges(names, (name) => {
    changed.add(name)
    if (!timer) timer = setTimeout(flush, SETTLE_MS)
  })

  function flush() {
    timer = 0
    if (host.isConnected) wasShown = true
    else if (wasShown) {
      stop()
      return
    }
    const batch = changed
    changed = new Set()
    onChange(batch)
  }

  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    window.removeEventListener('hashchange', stop)
    unwatch()
  }
  window.addEventListener('hashchange', stop)
  return stop
}
