/**
 * Score saving for the advanced games: live saves during play
 * (createRunScores) and the save-status pill.
 *
 * `finish()` saves the results through `recordScoresWithStatus(...)`. Per owner
 * preference (2026-06-19) the pill is ERROR-ONLY: a successful save (online) or
 * a safely-queued offline save shows NOTHING — only a genuine save failure
 * surfaces a small, non-blocking "Couldn't save score — tell an organizer" pill.
 *
 * It never rejects. Returns Promise<boolean> (true = saved or safely queued,
 * false = failed) for callers that care; callers may ignore it exactly like the
 * old fire-and-forget pattern.
 *
 * Offline note: with Firestore offline persistence an offline write is cached
 * immediately and replays on reconnect (idempotent via deterministic doc ids in
 * recordScores). `batch.commit()` doesn't resolve until reconnect, so offline we
 * fire the write and report success immediately rather than awaiting a promise
 * that won't settle until the network returns.
 */

import { recordScores, discardRun } from './leaderboard-api.js'
import { getScoreEventId, getScoreSchoolId } from '../screens/advanced-play-mode.js'

// Only `error` is rendered today (success/offline are silent per owner
// preference); the other entries are retained as the CSS-class map in case
// success feedback is ever re-enabled.
const STATES = {
  saving: { text: 'Saving score…', cls: 'saving' },
  saved:  { text: 'Score saved ✓', cls: 'saved' },
  queued: { text: 'Saved offline — will sync when online', cls: 'queued' },
  error:  { text: "Couldn't save score — tell an organizer", cls: 'error' },
}

function getPill() {
  let pill = document.querySelector('.score-save-pill')
  if (!pill) {
    pill = document.createElement('div')
    pill.className = 'score-save-pill'
    pill.setAttribute('role', 'status')
    pill.setAttribute('aria-live', 'polite')
    document.body.appendChild(pill)
  }
  // The advanced light/dark theme lives on #app; the pill is a direct child of
  // <body> so it can't inherit it. Mirror it onto the pill (same pattern as
  // help-overlay.js / leaderboard-modal.js).
  const app = document.getElementById('app')
  if (app && app.dataset.theme === 'light') pill.dataset.theme = 'light'
  else delete pill.dataset.theme
  return pill
}

function setState(pill, key) {
  const s = STATES[key]
  pill.textContent = s.text
  pill.className = `score-save-pill show ${s.cls}`
}

function scheduleDismiss(pill, delay) {
  clearTimeout(pill._dismissTimer)
  pill._dismissTimer = setTimeout(() => {
    pill.classList.remove('show')
    // Remove after the fade-out transition so a later save re-creates it clean.
    setTimeout(() => { if (!pill.classList.contains('show')) pill.remove() }, 450)
  }, delay)
}

const isOffline = () =>
  typeof navigator !== 'undefined' && navigator.onLine === false

/**
 * @param {{ gameId: string, runId: string, entries: Array, eventId: string|null }} payload
 * @returns {Promise<boolean>}
 */
function recordScoresWithStatus(payload) {
  // Success + offline-queued saves are SILENT (owner preference); only a real
  // failure surfaces a pill. Offline writes still queue and replay on reconnect.
  if (isOffline()) {
    recordScores(payload).catch(err => console.error('recordScores failed', err))
    return Promise.resolve(true)
  }

  return recordScores(payload)
    .then(() => true)
    .catch(err => {
      console.error('recordScores failed', err)
      const pill = getPill()
      setState(pill, 'error')
      scheduleDismiss(pill, 6000)
      return false
    })
}

/* ─── Live scores ─── */

// Longest a score change waits before it is saved, so a burst is one write.
const LIVE_SAVE_MS = 1500

// The game on screen, so the leaderboard can save its latest points on open.
let activeRun = null

/**
 * Score saving for one run of a game. Call `update()` whenever points change,
 * `finish()` once on results, and `discard()` when the player leaves and gives
 * up their progress.
 *
 * Live saves need a team or a school: other scores never reach a leaderboard,
 * so they are recorded only at the end. Going to another screen without
 * finishing or leaving (idle reset, browser Back, the leaderboard's Admin link)
 * settles the run with the points earned so far, the same as quitting. A closed
 * tab keeps its points too, but its scores stay marked live.
 *
 * @param {{ gameId: string, runId: string, getPlayers: () => Array }} run
 */
export function createRunScores({ gameId, runId, getPlayers }) {
  // Read now: an idle reset clears the session's play mode, and a save still
  // waiting at that moment must keep its event.
  const eventId = getScoreEventId()
  const schoolId = getScoreSchoolId()
  let timer = 0
  let saved = ''
  let done = false
  const blocked = new Set() // players whose points don't count (guess-guard.js)

  const onLeaderboard = (entries) => entries.some(e => e.teamId || e.schoolId)

  const payload = () => ({
    gameId,
    runId,
    eventId,
    entries: getPlayers().map((p, i) => ({
      playerName: p.name,
      teamId: p.teamId,
      ...(schoolId && !p.teamId ? { schoolId } : {}),
      points: blocked.has(i) ? 0 : p.score,
    })),
  })

  function save() {
    clearTimeout(timer)
    timer = 0
    if (done) return
    const { entries, ...rest } = payload()
    if (!onLeaderboard(entries)) return
    const points = entries.map(e => e.points).join()
    if (points === saved || (!saved && entries.every(e => !e.points))) return
    saved = points
    recordScores({ ...rest, entries, live: true }).catch(err => console.error('live score save failed', err))
  }

  function close() {
    clearTimeout(timer)
    window.removeEventListener('hashchange', settle)
    done = true
    if (activeRun === run) activeRun = null
  }

  function settle() {
    if (done) return
    const { entries } = payload()
    if (saved || (onLeaderboard(entries) && entries.some(e => e.points))) run.finish()
    else close()
  }

  const run = {
    countsForLeaderboard: (index) => Boolean(getPlayers()[index].teamId || schoolId),
    isBlocked: (index) => blocked.has(index),
    /**
     * Stop counting one player's points. The rest of the game's scores still
     * save, with 0 for this player, so score ids keep matching player order.
     * With nobody left who counts, the run is dropped.
     */
    block(index) {
      blocked.add(index)
      if (getPlayers().every((_, i) => blocked.has(i) || !run.countsForLeaderboard(i))) run.discard()
      else save()
    },
    save,
    update() {
      if (!done && !timer) timer = setTimeout(save, LIVE_SAVE_MS)
    },
    finish() {
      if (done) return
      close()
      recordScoresWithStatus(payload())
    },
    discard() {
      if (done) return
      close()
      if (saved) discardRun(runId).catch(err => console.error('discard run failed', err))
    },
  }
  activeRun = run
  window.addEventListener('hashchange', settle)
  return run
}

/** Save the current game's points now instead of waiting for the next save. */
export function flushLiveScores() {
  if (activeRun) activeRun.save()
}
