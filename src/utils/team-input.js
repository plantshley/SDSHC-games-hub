/**
 * Shared player + team input rows for advanced game intros.
 *
 * Behavior depends on the current Play Mode (sessionStorage):
 *   - "team":  each player gets a Team/School dropdown (combobox.js) sourced
 *              from the active event's APPROVED roster, labeled "Name · School".
 *              Free-typing resolves against the whole roster first (pending
 *              teams included), then creates a pending team, linking it to a
 *              school only on an exact school-name match. Sessions of one Day
 *              share a roster, so a team approved in any of them is listed.
 *   - "school": no event running. No team line; a notice names the school
 *              this session plays for (score-save-status.js tags the scores).
 *   - "casual" or unset: NO team line is rendered — just the player-name
 *              input. Scores still record (with teamId=null) but won't roll
 *              up to any team's leaderboard row.
 *
 * The name field starts blank. What someone types is kept in `typedName`, and
 * `name` is worked out from it (assignPlayerNames): a blank name becomes the
 * team's name, or "Player N" with no team.
 *
 * Player objects keep their existing shape (`name`, `color`, etc.) plus
 * fields populated when in team mode: `teamId` (string|null), `teamName`
 * (string), and the team's look (`teamLine`, `teamColors`; `color` and
 * `color2` become the team's colors). See player-identity.js.
 *
 * Rendering is incremental. On the +/- player picker, existing rows stay put
 * and only the single added/removed row animates in or out — no full wipe and
 * rebuild (which made every player blink out and back in). The first render in
 * a given mode builds all rows; subsequent calls reconcile against the DOM.
 */

import {
  getActiveEventId,
  setActiveEventId,
  getEventById,
  getEventRoster,
  getOrCreateTeam,
  addTeamToEventRoster,
} from './leaderboard-api.js'
import { isClean } from './profanity.js'
import { getPlayMode, setPlayMode, getSessionSchool } from '../screens/advanced-play-mode.js'
import { watchWhileShown } from './live-data.js'
import { attachCombobox } from './combobox.js'
import { normalizeName } from './leaderboard-shared.js'
import { setPlayerTeam, assignPlayerNames, assignPlayerColors, playerDotStyle, paintPlayerDot } from './player-identity.js'

// Last-fetched roster per container, so reconcile (sync) can build appended
// team rows without re-fetching and wiping the whole list.
const rosterByContainer = new WeakMap()

// Player object → its row's resolveTeam fn, so commitTeams(players) can force a
// typed-but-uncommitted team name to resolve before a game snapshots players.
const resolverByPlayer = new WeakMap()

// Row → repaint its "on roster" / "awaiting approval" mark and open dropdown
// after the roster changed on another device.
const refresherByRow = new WeakMap()

// Containers already being watched, so a rebuild doesn't watch twice.
const watched = new WeakSet()

/**
 * Dropdown options for a row: this event's APPROVED roster only. Pending teams
 * are intentionally excluded so players don't see unmoderated names suggested.
 * They can still type their team manually if it's awaiting approval.
 */
function teamOptions(roster) {
  return roster
    .filter(t => t.rosterStatus === 'approved' && t.teamStatus !== 'hidden')
    .map(t => ({ value: t.teamId, label: t.label || t.teamName }))
    .sort((a, b) => a.label.localeCompare(b.label))
}

/**
 * Find the roster team a typed value refers to: an exact label match
 * ("Team 1 · Brookings") first, then a bare name shared by exactly one roster
 * team. Pending roster teams count, so a team awaiting approval still resolves.
 */
function findRosterTeam(roster, val) {
  const norm = normalizeName(val)
  // A hidden team was moderated away; typing its name must not attach it.
  roster = roster.filter(r => r.teamStatus !== 'hidden')
  const byLabel = roster.find(r => normalizeName(r.label || r.teamName) === norm)
  if (byLabel) return byLabel
  const byName = roster.filter(r => normalizeName(r.teamName) === norm)
  return byName.length === 1 ? byName[0] : null
}

/**
 * Render player rows into the given container. Behaviour is mode-aware and
 * incremental (see file header).
 *
 * Players array is mutated directly via input handlers. Caller can read
 * back `player.name`, `player.teamId`, `player.teamName` after start.
 */
export function renderTeamPlayerRows(container, players, options = {}) {
  const opts = { maxNameLen: 16, ...options }
  const mode = getPlayMode()
  const eventId = getActiveEventId()
  const wantMode = mode === 'team' && eventId ? 'team' : mode === 'school' ? 'school' : 'casual'

  // Already built in this same mode? Reconcile in place. Otherwise (first
  // render, mode switch, or still showing the loading placeholder) full build.
  const alreadyBuilt =
    container.dataset.rowMode === wantMode &&
    container.children.length > 0 &&
    !container.querySelector('.adv-team-loading')

  if (wantMode !== 'team') players.forEach(clearPlayerTeam)
  refreshPlayers(container, players)

  if (!alreadyBuilt) {
    if (wantMode === 'team') buildTeamModeRows(container, players, eventId, opts)
    else if (wantMode === 'school') buildSchoolRows(container, players, opts)
    else buildCasualRows(container, players, opts)
    return
  }

  if (wantMode === 'team') reconcileTeamRows(container, players, eventId, opts)
  else reconcileCasualRows(container, players, opts)
}

/**
 * Force any typed-but-uncommitted team names to resolve to teamIds before a
 * game snapshots its players. Each advanced game's Start handler awaits this.
 *
 * Why it's needed: tapping Start blurs the team field, which fires resolveTeam
 * asynchronously — but the game copies `players` synchronously right after,
 * freezing teamId=null, so the run records teamless. Awaiting here guarantees
 * teamId has landed before the snapshot.
 *
 * Works offline too: getOrCreateTeam + addTeamToEventRoster use settleWrite, so
 * their Firestore writes don't block while offline (they cache immediately and
 * replay on reconnect). That keeps this awaitable in both states, so teamId
 * lands before the snapshot even for a team created offline in the PWA. Capped
 * at 4s so a genuinely stuck resolution can't trap the player at the intro.
 */
export async function commitTeams(players) {
  if (!Array.isArray(players)) return
  const resolvers = players.map(p => resolverByPlayer.get(p)).filter(Boolean)
  if (resolvers.length) {
    await Promise.race([
      Promise.all(resolvers.map(r => r())),
      new Promise(res => setTimeout(res, 4000)),
    ])
  }
  assignPlayerNames(players)
}

/* ─── Player team identity ─── */

function clearPlayerTeam(player) {
  player.teamId = null
  player.teamName = ''
  setPlayerTeam(player, null)
}

/**
 * Update every player's name and colors, and the rows showing them, after a
 * name or team changed (one player's change can affect teammates). A blank name
 * field shows the name that player will get as its placeholder.
 */
function refreshPlayers(container, players) {
  assignPlayerNames(players)
  assignPlayerColors(players)
  if (!container) return
  liveRows(container).forEach((row, i) => {
    if (!players[i]) return
    paintPlayerDot(row.querySelector('.adv-sw-name-dot'), players[i])
    row.querySelector('.adv-team-name-input').placeholder = players[i].name
  })
}

/* ─── Row enter / exit animation helpers ─── */

// Rows already on their way out (mid collapse animation) shouldn't count
// toward the live row total, so a quick −then−+ doesn't double-build.
function liveRows(container) {
  return [...container.children].filter(
    r =>
      !r.classList.contains('adv-row-removing') &&
      !r.classList.contains('adv-team-loading') &&
      !r.classList.contains('adv-team-notice')
  )
}

function animateRowIn(row) {
  row.classList.add('adv-row-entering')
  const done = () => {
    row.classList.remove('adv-row-entering')
    row.removeEventListener('animationend', done)
  }
  row.addEventListener('animationend', done)
}

function animateRowOut(row) {
  row.classList.add('adv-row-removing')
  const remove = () => { if (row.isConnected) row.remove() }
  row.addEventListener('animationend', remove)
  // Safety net in case animationend never fires (reduced-motion, etc.).
  setTimeout(remove, 320)
}

/* ─── Casual mode ─── */

function buildCasualRow(player, i, players, { maxNameLen }) {
  const row = document.createElement('div')
  row.className = 'adv-sw-name-row'
  row.dataset.idx = i
  row.innerHTML = `
    <span class="adv-sw-name-dot" style="${playerDotStyle(player)}"></span>
    <input
      class="adv-sw-name-input adv-team-name-input"
      data-idx="${i}"
      value="${escapeAttr(player.typedName)}"
      maxlength="${maxNameLen}"
      spellcheck="false"
      placeholder="${escapeAttr(player.name)}"
    />
  `
  const input = row.querySelector('.adv-team-name-input')
  input.addEventListener('input', () => {
    player.typedName = input.value
    refreshPlayers(row.parentElement, players)
  })
  return row
}

function buildCasualRows(container, players, opts) {
  container.dataset.rowMode = 'casual'
  container.innerHTML = ''
  players.forEach((p, i) => container.appendChild(buildCasualRow(p, i, players, opts)))
}

/**
 * School play: casual rows (no team line) under a notice naming the school
 * every score this session counts for.
 */
function buildSchoolRows(container, players, opts) {
  buildCasualRows(container, players, opts)
  container.dataset.rowMode = 'school'
  const school = getSessionSchool()
  const notice = document.createElement('div')
  notice.className = 'adv-team-notice'
  notice.setAttribute('role', 'status')
  notice.textContent = school
    ? `Playing for ${school.name}. Scores count toward its All-Time total.`
    : 'No school chosen, so scores won\'t count toward a school.'
  container.prepend(notice)
}

function reconcileCasualRows(container, players, opts) {
  const rows = liveRows(container)
  // Remove trailing rows beyond the new count (animated collapse).
  for (let i = rows.length - 1; i >= players.length; i--) animateRowOut(rows[i])
  // Append rows for newly-added players (animated grow-in).
  for (let i = rows.length; i < players.length; i++) {
    const row = buildCasualRow(players[i], i, players, opts)
    container.appendChild(row)
    animateRowIn(row)
  }
}

/* ─── Deleted event ─── */

/**
 * The event was deleted from another device while this one was in team play.
 * Drop the stale pointer, switch the session to casual, rebuild the rows
 * without team fields, and say why. Without this, team names never register
 * and scores save under an event that no longer exists.
 */
function switchToCasualForDeletedEvent(container, players, eventId, opts) {
  // Already handled by another row, or the device has since joined a
  // different event. Returns whether it switched.
  if (container.dataset.rowMode !== 'team' || getActiveEventId() !== eventId) return false
  setActiveEventId(null)
  setPlayMode('casual')
  // Old rows' resolvers would read their detached team inputs and create teams.
  players.forEach(p => {
    resolverByPlayer.delete(p)
    clearPlayerTeam(p)
  })
  refreshPlayers(null, players)
  buildCasualRows(container, players, opts)
  const notice = document.createElement('div')
  notice.className = 'adv-team-notice'
  notice.setAttribute('role', 'status')
  notice.textContent = "This event was removed, so you're now in casual play. Scores won't count toward a team."
  container.prepend(notice)
  return true
}

/* ─── Team mode ─── */

function buildTeamRow(player, i, players, eventId, roster, opts) {
  const { maxNameLen } = opts
  const row = document.createElement('div')
  row.className = 'adv-team-row'
  row.dataset.idx = i
  row.innerHTML = `
    <div class="adv-team-line-name">
      <span class="adv-sw-name-dot" style="${playerDotStyle(player)}"></span>
      <input
        class="adv-sw-name-input adv-team-name-input"
        data-idx="${i}"
        value="${escapeAttr(player.typedName)}"
        maxlength="${maxNameLen}"
        spellcheck="false"
        autocomplete="off"
        placeholder="${escapeAttr(player.name)}"
      />
    </div>
    <div class="adv-team-line-team">
      <span class="adv-team-label">Team</span>
      <input
        class="adv-team-input"
        data-idx="${i}"
        value="${escapeAttr(player.teamName || '')}"
        maxlength="40"
        spellcheck="false"
        autocomplete="off"
        placeholder="Select or type"
      />
    </div>
    <span class="adv-team-feedback" data-idx="${i}"></span>
  `
  attachTeamRowHandlers(row, player, i, players, eventId, roster, opts)
  return row
}

function attachTeamRowHandlers(row, player, i, players, eventId, roster, opts) {
  // Name input handler
  const nameInput = row.querySelector('.adv-team-name-input')
  nameInput.addEventListener('input', () => {
    player.typedName = nameInput.value
    refreshPlayers(row.parentElement, players)
  })

  // Team input handler — debounced resolve on input + immediate on blur/Enter
  const input = row.querySelector('.adv-team-input')
  const fb = row.querySelector('.adv-team-feedback')
  // The roster this row should see: the container's cache (kept fresh as teams
  // register) or the one it was built with.
  const currentRoster = () => rosterByContainer.get(row.parentElement) || roster

  // Serialize this row's resolutions through one chain so two commits never run
  // getOrCreateTeam concurrently. Concurrent "does this name exist?" queries are
  // exactly what create duplicate team docs: both see "no" and both create. With
  // a chain, the first create completes (and becomes queryable) before the next
  // queued resolution runs, so it finds the existing team instead of duplicating
  // — for ANY interleaving (change+blur, or edit-then-recommit-back).
  let chain = Promise.resolve()
  let resolvedVal = null   // value last resolved onto player.teamId

  function showStatus(entry) {
    const approved = !!entry && entry.rosterStatus === 'approved'
    fb.className = `adv-team-feedback adv-team-feedback-${approved ? 'approved' : 'pending'}`
    fb.textContent = approved ? '✓ on roster' : '↻ awaiting approval'
  }

  const resolveTeam = () => {
    const val = input.value.trim()
    if (!val) {
      clearPlayerTeam(player)
      refreshPlayers(row.parentElement, players)
      resolvedVal = null
      fb.className = 'adv-team-feedback'
      fb.textContent = ''
      return Promise.resolve()
    }
    if (!isClean(val)) {
      clearPlayerTeam(player)
      refreshPlayers(row.parentElement, players)
      resolvedVal = null
      fb.className = 'adv-team-feedback adv-team-feedback-error'
      fb.textContent = 'Pick a different name'
      return Promise.resolve()
    }
    // Already committed this exact name — no new work, but return the chain so a
    // caller (commitTeams) still awaits any resolution still in flight.
    if (val === resolvedVal && player.teamId) return chain

    chain = chain.then(async () => {
      // A prior queued resolution may have already handled this exact value.
      if (val === resolvedVal && player.teamId) return
      // The event was deleted and the rows switched to casual while this was queued.
      if (getPlayMode() !== 'team') return
      try {
        // A team already on this event's roster wins over a global lookup, so
        // "Team 1 · Brookings" and a bare "Team 1" both land on the right team
        // even when another school also has a "Team 1".
        const hit = findRosterTeam(currentRoster(), val)
        const result = hit
          ? { teamId: hit.teamId, name: hit.label || hit.teamName }
          : await getOrCreateTeam(val, undefined, { autoMatch: true })
        // Another row may have switched to casual while this lookup was in
        // flight. Assigning now would leak a teamId into a casual run.
        if (getPlayMode() !== 'team') return
        // Tag the player as early as possible — before the (idempotent) roster
        // writes — so teamId is set the moment the team doc exists. A game's
        // Start handler awaits commitTeams() before snapshotting players, so
        // this is what keeps scores carrying the team instead of recording
        // teamless.
        player.teamId = result.teamId
        player.teamName = val
        resolvedVal = val
        setPlayerTeam(player, hit || { teamName: result.name })
        refreshPlayers(row.parentElement, players)
        // Whether pre-existing or just created, add it to the event roster
        // (idempotent) so future player setups can pick it. With no event, the
        // session's own list plays that role.
        await addTeamToEventRoster(eventId, result.teamId)
        const updatedRoster = await getEventRoster(eventId)
        // Keep the per-container roster cache fresh so rows added afterward see
        // the team that was just registered.
        const owner = row.parentElement
        if (owner) rosterByContainer.set(owner, updatedRoster)
        const rEntry = updatedRoster.find(r => r.teamId === result.teamId)
        // A brand-new team's colors and school come back with the roster.
        if (rEntry && player.teamId === result.teamId) {
          setPlayerTeam(player, rEntry)
          refreshPlayers(owner, players)
        }
        showStatus(rEntry)
      } catch (err) {
        // addTeamToEventRoster reads the event doc first, so a deleted event
        // surfaces here without an extra read before every team commit.
        if (err && err.message === 'Event not found') {
          // Cleared here too in case the switch below is skipped (another row
          // already switched, so this row is detached).
          clearPlayerTeam(player)
          const owner = row.parentElement
          if (owner) switchToCasualForDeletedEvent(owner, players, eventId, opts)
          return
        }
        console.error('team lookup failed', err)
      }
    })
    return chain
  }

  // Let commitTeams(players) force this row to resolve before a game starts.
  resolverByPlayer.set(player, resolveTeam)

  // Resolve/create only on commit — tapping out (blur), Enter, or picking a
  // datalist option (change). Resolving on every keystroke would spawn a
  // pending team for each partial name ("P", "Pi", "Pie", …), flooding the
  // admin queue. While typing we just clear stale feedback; the team isn't
  // registered (and "awaiting approval" doesn't show) until the field commits.
  input.addEventListener('input', () => {
    // Persist the raw text immediately so a re-render keeps what was typed.
    // The team itself isn't created until the field commits (blur/Enter/
    // datalist pick), so partial names typed letter-by-letter don't each spawn
    // a pending team in the admin queue.
    player.teamName = input.value.trim()
    fb.className = 'adv-team-feedback'
    fb.textContent = ''
  })
  // Attached before the Enter handler below so picking a row with Enter wins
  // over Enter's blur-to-commit.
  const combo = attachCombobox(input, {
    getOptions: () => teamOptions(currentRoster()),
    emptyText: (query) => query ? 'No approved teams match.' : 'No approved teams yet. Type your team name.',
    onSelect: (option) => {
      input.value = option.label
      player.teamName = option.label
      resolveTeam()
    },
  })
  refresherByRow.set(row, (fresh) => {
    combo.refresh()
    // Only a settled team: while someone is typing, the mark stays cleared.
    if (!player.teamId || input.value.trim() !== resolvedVal) return
    const entry = fresh.find(r => r.teamId === player.teamId)
    if (entry) setPlayerTeam(player, entry)
    showStatus(entry)
  })
  input.addEventListener('change', resolveTeam)
  input.addEventListener('blur', resolveTeam)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      input.blur()
    }
  })

  // Pre-fill feedback if the player already had a team selected.
  if (player.teamId) {
    resolvedVal = player.teamName
    const rEntry = roster.find(r => r.teamId === player.teamId)
    if (rEntry) showStatus(rEntry)
  } else if (player.teamName) {
    // Row was rebuilt with typed text that hadn't committed yet (e.g. the
    // field was focused when another player was added). Commit it now so the
    // team is saved instead of silently dropped.
    resolveTeam()
  }
}

async function buildTeamModeRows(container, players, eventId, opts) {
  container.dataset.rowMode = 'team'
  // Show a loading placeholder while we fetch the roster.
  container.innerHTML = `<div class="adv-team-loading">Loading roster…</div>`
  // getEventRoster returns [] for a missing event, so read the event too to
  // tell "deleted" (null) from "no teams yet". A rejected read (offline, cold
  // cache) is NOT deletion: stay in team mode.
  const [roster, ev] = await Promise.all([
    // Offline with a cold cache this can reject; fall back to an empty list
    // (typing a team still works) instead of hanging on "Loading roster…".
    getEventRoster(eventId).catch(err => {
      console.error('roster load failed', err)
      return []
    }),
    getEventById(eventId).catch(() => undefined),
  ])
  if (ev === null) {
    // If the device joined a different event meanwhile, rebuild for that one
    // instead of leaving the loading placeholder up.
    if (!switchToCasualForDeletedEvent(container, players, eventId, opts)) {
      renderTeamPlayerRows(container, players, opts)
    }
    return
  }
  rosterByContainer.set(container, roster)
  container.innerHTML = ''
  players.forEach((p, i) =>
    container.appendChild(buildTeamRow(p, i, players, eventId, roster, opts))
  )
  if (watched.has(container)) return
  watched.add(container)
  watchWhileShown(container, ['teams', 'schools', 'events'], async () => {
    // The game has started, or the rows switched to casual.
    if (!container.isConnected || container.dataset.rowMode !== 'team') return
    const current = getActiveEventId()
    if (!current) return
    const [fresh, event] = await Promise.all([
      getEventRoster(current).catch(() => null),
      getEventById(current).catch(() => undefined),
    ])
    if (container.dataset.rowMode !== 'team') return
    if (event === null) {
      switchToCasualForDeletedEvent(container, players, current, opts)
      return
    }
    if (!fresh) return
    rosterByContainer.set(container, fresh)
    for (const row of liveRows(container)) refresherByRow.get(row)?.(fresh)
    refreshPlayers(container, players)
  })
}

function reconcileTeamRows(container, players, eventId, opts) {
  const roster = rosterByContainer.get(container) || []
  const rows = liveRows(container)
  for (let i = rows.length - 1; i >= players.length; i--) animateRowOut(rows[i])
  for (let i = rows.length; i < players.length; i++) {
    const row = buildTeamRow(players[i], i, players, eventId, roster, opts)
    container.appendChild(row)
    animateRowIn(row)
  }
}

function escapeAttr(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
