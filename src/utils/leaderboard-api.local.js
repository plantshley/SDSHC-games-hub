/**
 * Leaderboard data layer — Phase 1A (localStorage only).
 *
 * All functions return Promises so Phase 1B can swap the bodies for Firestore
 * calls without touching any caller. Function signatures are frozen.
 *
 * Keys:
 *   sdshc-lb-teams        { schemaVersion, teams: [{ id, name, normalized, status, schoolId?, color1, color2, createdAt }] }
 *   sdshc-lb-schools      { schemaVersion, schools: [{ id, name, normalized, status, color1?, color2?, createdAt }] }
 *   sdshc-lb-events       { events: [{ id, name, session?, startedAt, endedAt|null, status }] }
 *   sdshc-lb-scores       { scores: [ScoreEntry] }
 *   sdshc-lb-active-event eventId|null (per-kiosk)
 *   sdshc-lb-kiosk-id     stable UUID for this device
 *
 *   ScoreEntry = { id, runId, ts, gameId, playerName, teamId|null, schoolId|null, points,
 *                  eventId|null, kioskId, live? }
 *
 * Team status (`team.status`): "pending" | "approved" | "hidden". Controls
 * visibility on the statewide leaderboard scopes (`all`, and the `month` scope
 * which the API supports but no UI tab currently surfaces).
 *
 * Event roster (`event.roster`): [{ teamId, status: "pending"|"approved" }].
 * Independent of statewide approval. The event leaderboard shows teams only
 * if they're on the event roster with status "approved". This separation
 * lets an organizer approve a team for a specific event without committing
 * to statewide visibility, and vice versa.
 */

import { getGamePar } from '../data/advanced-game-registry.js'
import { deriveTeamColors, getTeamColors, schoolColorsPatch } from './team-colors.js'
import { effectivelyOpen, eventEndsAt, eventStartPatch, DEFAULT_EVENT_DURATION_MS } from './event-status.js'
import {
  normalizeName,
  joinRoster,
  resolveTeamIdentity,
  aggregateLeaderboard,
  dayEventIds,
  dayRoster,
  mergeDayRoster,
  withdrawnTeamIds,
  withdrawnFrom,
  survivorPatch,
  isWithdrawnMark,
  dayApprovedTeamIds,
  takeOffRoster,
} from './leaderboard-shared.js'

const K_TEAMS = 'sdshc-lb-teams'
const K_SCHOOLS = 'sdshc-lb-schools'
const K_EVENTS = 'sdshc-lb-events'
const K_SCORES = 'sdshc-lb-scores'
const K_ACTIVE = 'sdshc-lb-active-event'
const K_KIOSK = 'sdshc-lb-kiosk-id'

const SCHEMA_VERSION = 1

/* ─── ID generation ─── */

function genId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

/* ─── Raw storage helpers ─── */

// Called with the storage key after each write (watchLeaderboard, watchChanges).
const watchers = new Set()

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch (err) {
    console.error('leaderboard-api: failed to write', key, err)
  }
  watchers.forEach(notify => notify(key))
}

function getTeamsRaw() {
  return readJSON(K_TEAMS, { schemaVersion: SCHEMA_VERSION, teams: [] })
}

function getSchoolsRaw() {
  return readJSON(K_SCHOOLS, { schemaVersion: SCHEMA_VERSION, schools: [] })
}

function getEventsRaw() {
  return readJSON(K_EVENTS, { events: [] })
}

function getScoresRaw() {
  return readJSON(K_SCORES, { scores: [] })
}

/* ─── Cache warm-up (no-op for localStorage; real in the Firestore backend) ─── */

/**
 * Parity stub so the backend selector exposes the same surface in both modes.
 * localStorage has nothing to pre-fetch, so this resolves immediately.
 */
export async function warmLeaderboardCache() {}

/* ─── Kiosk identity ─── */

export function getKioskId() {
  let id = localStorage.getItem(K_KIOSK)
  if (!id) {
    id = genId()
    localStorage.setItem(K_KIOSK, id)
  }
  return id
}

/* ─── Teams ─── */

/**
 * Look up a team by name + school. Returns its current record if found (in any
 * status), else creates one with status "pending" and returns it. See
 * `resolveTeamIdentity` in leaderboard-shared.js for how `schoolId` and
 * `autoMatch` pick the team.
 *
 * Optional `colors` sets the team's accent pair on creation (manual pick from
 * the roster screen). When omitted — e.g. a player just typing a new name on a
 * game intro — the matched school's colors are used, or with no school a
 * deterministic pair derived from the new team's id.
 * An existing team is returned unchanged; its colors are never overwritten here.
 * `colorsPicked` records that someone chose `colors` by hand, so setting the
 * team's school later leaves them alone (schoolColorsPatch in team-colors.js).
 *
 * @param {string} name
 * @param {{ color1: string, color2: string }} [colors]
 * @param {{ schoolId?: string|null, autoMatch?: boolean, colorsPicked?: boolean }} [opts]
 * @returns {Promise<{ teamId: string, status: 'pending'|'approved'|'hidden', name: string, schoolId: string|null }>}
 */
export async function getOrCreateTeam(name, colors, { schoolId = null, autoMatch = false, colorsPicked = false } = {}) {
  const cleaned = String(name || '').trim()
  if (!cleaned) throw new Error('Team name required')

  const norm = normalizeName(cleaned)
  const data = getTeamsRaw()
  const schools = getSchoolsRaw().schools
  const resolved = resolveTeamIdentity({
    name: cleaned,
    teams: data.teams,
    schools: autoMatch ? schools : [],
    schoolId,
    autoMatch,
  })
  const existing = resolved.existing
  if (existing) {
    return { teamId: existing.id, status: existing.status, name: existing.name, schoolId: existing.schoolId || null }
  }

  const id = genId()
  const school = schools.find(s => s.id === resolved.schoolId)
  const picked = colors && colors.color1 && colors.color2 ? colors
    : school ? getTeamColors(school)
    : deriveTeamColors(id)
  const newTeam = {
    id,
    name: cleaned,
    normalized: norm,
    status: 'pending',
    schoolId: resolved.schoolId,
    color1: picked.color1,
    color2: picked.color2,
    colorsPicked,
    createdAt: Date.now(),
    createdByKiosk: getKioskId(),
  }
  data.teams.push(newTeam)
  data.schemaVersion = SCHEMA_VERSION
  writeJSON(K_TEAMS, data)
  return { teamId: newTeam.id, status: newTeam.status, name: newTeam.name, schoolId: newTeam.schoolId }
}

export async function listApprovedTeams() {
  return getTeamsRaw().teams.filter(t => t.status === 'approved')
}

export async function listPendingTeams() {
  return getTeamsRaw().teams.filter(t => t.status === 'pending')
}

export async function listAllTeams() {
  return [...getTeamsRaw().teams]
}

/** Every team but the withdrawn ones (withdrawnTeamIds). One with scores stays listed. */
export async function listAdminTeams() {
  const teams = getTeamsRaw().teams
  const gone = new Set(unusedTeams(withdrawnTeamIds(teams, getEventsRaw().events)))
  return teams.filter(t => !gone.has(t.id))
}

function unusedTeams(ids) {
  const scored = new Set(getScoresRaw().scores.map(s => s.teamId))
  return ids.filter(id => !scored.has(id))
}

export async function getTeamById(id) {
  return getTeamsRaw().teams.find(t => t.id === id) || null
}

export async function approveTeam(id) {
  return updateTeam(id, { status: 'approved' })
}

export async function hideTeam(id) {
  return updateTeam(id, { status: 'hidden' })
}

export async function renameTeam(id, newName) {
  const cleaned = String(newName || '').trim()
  if (!cleaned) throw new Error('Name required')
  const norm = normalizeName(cleaned)
  const data = getTeamsRaw()
  const self = data.teams.find(t => t.id === id)
  if (!self) throw new Error('Team not found')
  // If another team at the SAME school already uses this name, merge into it.
  // Same name at a different school is a different team.
  const collision = data.teams.find(t =>
    t.normalized === norm && t.id !== id && (t.schoolId || null) === (self.schoolId || null)
  )
  if (collision) {
    await mergeTeams(id, collision.id)
    return collision
  }
  return updateTeam(id, { name: cleaned, normalized: norm })
}

export async function setTeamColors(id, color1, color2) {
  return updateTeam(id, { color1, color2, colorsPicked: true })
}

/**
 * Set or clear a team's school (admin). If a team with the same name already
 * belongs to the target school, the two are the same team: merge into it.
 * The team takes the school's colors unless its own were picked by hand.
 */
export async function setTeamSchool(id, schoolId) {
  const sid = schoolId || null
  const data = getTeamsRaw()
  const self = data.teams.find(t => t.id === id)
  if (!self) throw new Error('Team not found')
  const collision = data.teams.find(t =>
    t.id !== id && t.normalized === self.normalized && (t.schoolId || null) === sid
  )
  if (collision) {
    await mergeTeams(id, collision.id)
    return collision
  }
  const schools = getSchoolsRaw().schools
  const school = schools.find(s => s.id === sid)
  const previous = schools.find(s => s.id === self.schoolId)
  return updateTeam(id, { schoolId: sid, ...schoolColorsPatch(self, school, previous) })
}

function updateTeam(id, patch) {
  const data = getTeamsRaw()
  const idx = data.teams.findIndex(t => t.id === id)
  if (idx === -1) throw new Error('Team not found')
  data.teams[idx] = { ...data.teams[idx], ...patch }
  writeJSON(K_TEAMS, data)
  return data.teams[idx]
}

/**
 * Delete a team and ALL its score entries AND its entries in every event's
 * roster. Without the roster cleanup, an orphan roster entry can reference a
 * deleted teamId — and worse, when a player re-types the same name on a game
 * intro, `getOrCreateTeam` creates a fresh team with the same name (different
 * id) and adds it to the roster, making the "deleted" team appear to come
 * back. Wiping rosters here ensures delete really means delete.
 */
export async function deleteTeam(id) {
  const teamsData = getTeamsRaw()
  teamsData.teams = teamsData.teams.filter(t => t.id !== id)
  writeJSON(K_TEAMS, teamsData)

  const scoresData = getScoresRaw()
  scoresData.scores = scoresData.scores.filter(s => s.teamId !== id)
  writeJSON(K_SCORES, scoresData)

  const eventsData = getEventsRaw()
  let changed = false
  for (const ev of eventsData.events) {
    if (ev.roster && ev.roster.some(r => r.teamId === id)) {
      ev.roster = ev.roster.filter(r => r.teamId !== id)
      changed = true
    }
  }
  if (changed) writeJSON(K_EVENTS, eventsData)
}

/**
 * Rename `fromId` into `toId`: all scores re-tagged, source team removed.
 * Adopts the destination team's name and status.
 */
export async function mergeTeams(fromId, toId) {
  if (fromId === toId) return
  const teamsData = getTeamsRaw()
  const fromIdx = teamsData.teams.findIndex(t => t.id === fromId)
  const toIdx = teamsData.teams.findIndex(t => t.id === toId)
  if (fromIdx === -1 || toIdx === -1) throw new Error('Team not found')

  const scoresData = getScoresRaw()
  scoresData.scores.forEach(s => {
    if (s.teamId === fromId) s.teamId = toId
  })
  writeJSON(K_SCORES, scoresData)

  // Re-point every event roster from the loser to the survivor so a merge
  // leaves no orphaned "(deleted team)" entry and carries event approval over.
  const eventsData = getEventsRaw()
  const to = teamsData.teams[toIdx]
  Object.assign(to, survivorPatch(teamsData.teams[fromIdx], to, eventsData.events))
  let eventsChanged = false
  eventsData.events.forEach(ev => {
    const next = reconcileRoster(ev.roster, fromId, toId)
    if (next) {
      ev.roster = next
      eventsChanged = true
    }
  })
  if (eventsChanged) writeJSON(K_EVENTS, eventsData)

  teamsData.teams.splice(fromIdx, 1)
  writeJSON(K_TEAMS, teamsData)
}

/**
 * Re-point a single event's roster from `fromId` to `toId` during a merge.
 * Returns the new roster array, or `null` if the event isn't affected (so the
 * caller can skip the write). If both teams are on the roster, the loser entry
 * is dropped and the survivor keeps the MORE-approved of the two statuses so a
 * merge never silently downgrades a visibility the organizer set. A withdrawn
 * team's mark (withdrawnTeamIds) goes away, or it would hide the survivor.
 */
function reconcileRoster(before, fromId, toId) {
  if (!Array.isArray(before)) return null
  const roster = before.filter(r =>
    !(isWithdrawnMark(r) && (r.teamId === fromId || r.teamId === toId)))
  const fromEntries = roster.filter(r => r.teamId === fromId)
  if (fromEntries.length === 0) return roster.length < before.length ? roster : null
  const toEntries = roster.filter(r => r.teamId === toId)
  if (toEntries.length === 0) {
    // Winner not yet on the roster: just re-point the loser's entry onto it.
    return roster.map(r => (r.teamId === fromId ? { ...r, teamId: toId } : r))
  }
  // Winner already present: drop the loser and collapse to a single winner row
  // (defensive — a corrupt/colliding write could in theory leave duplicates),
  // keeping the FIRST winner entry so its addedAt/join-time stands. More-approved
  // wins (explicit 'pending' fallback so a future third status can't slip through).
  const entries = [...fromEntries, ...toEntries]
  const status = entries.some(e => e.status === 'approved') ? 'approved' : 'pending'
  const removed = entries.every(e => e.removed)
  let keptWinner = false
  return roster
    .filter(r => r.teamId !== fromId)
    .filter(r => {
      if (r.teamId !== toId) return true
      if (keptWinner) return false
      keptWinner = true
      return true
    })
    .map(r => (r.teamId === toId ? { ...r, status, removed } : r))
}

/* ─── Schools ─── */

/**
 * Look up a school by normalized name (any status); create it as "pending" if
 * missing. Kiosk path: a typed-in new school waits for admin approval before it
 * appears on any board or in kiosk search.
 * @returns {Promise<{ schoolId: string, status: string, name: string }>}
 */
export async function getOrCreateSchool(name) {
  const cleaned = String(name || '').trim()
  if (!cleaned) throw new Error('School name required')
  const norm = normalizeName(cleaned)
  const data = getSchoolsRaw()
  const existing = data.schools.find(s => s.normalized === norm)
  if (existing) return { schoolId: existing.id, status: existing.status, name: existing.name }
  const school = {
    id: genId(),
    name: cleaned,
    normalized: norm,
    status: 'pending',
    createdAt: Date.now(),
    createdByKiosk: getKioskId(),
  }
  data.schools.push(school)
  data.schemaVersion = SCHEMA_VERSION
  writeJSON(K_SCHOOLS, data)
  return { schoolId: school.id, status: school.status, name: school.name }
}

/**
 * Admin path: create a school already approved, or approve the existing one
 * with that name. Either way, an unlinked team named exactly like it is linked.
 */
export async function createApprovedSchool(name) {
  const { schoolId } = await getOrCreateSchool(name)
  return approveSchool(schoolId)
}

export async function listApprovedSchools() {
  return getSchoolsRaw().schools.filter(s => s.status === 'approved')
}

export async function listPendingSchools() {
  return getSchoolsRaw().schools.filter(s => s.status === 'pending')
}

export async function listAllSchools() {
  return [...getSchoolsRaw().schools]
}

export async function getSchoolById(id) {
  return getSchoolsRaw().schools.find(s => s.id === id) || null
}

export async function approveSchool(id) {
  const updated = updateSchool(id, { status: 'approved' })
  linkTeamsToSchool(id)
  return updated
}

export async function setSchoolColors(id, color1, color2) {
  return updateSchool(id, { color1, color2 })
}

export async function renameSchool(id, newName) {
  const cleaned = String(newName || '').trim()
  if (!cleaned) throw new Error('Name required')
  const norm = normalizeName(cleaned)
  const collision = getSchoolsRaw().schools.find(s => s.normalized === norm && s.id !== id)
  if (collision) {
    await mergeSchools(id, collision.id)
    return collision
  }
  return updateSchool(id, { name: cleaned, normalized: norm })
}

/**
 * Fold `fromId` into `toId`: every team re-pointed, source school removed. A
 * team that now collides by name with a team already at `toId` merges into it.
 */
export async function mergeSchools(fromId, toId) {
  if (fromId === toId) return
  const before = getSchoolsRaw().schools
  if (!before.some(s => s.id === fromId) || !before.some(s => s.id === toId)) {
    throw new Error('School not found')
  }
  const movers = getTeamsRaw().teams.filter(t => t.schoolId === fromId).map(t => t.id)
  for (const teamId of movers) await setTeamSchool(teamId, toId)
  // School-play scores (no team) carry the school directly.
  const scoresData = getScoresRaw()
  let moved = false
  for (const s of scoresData.scores) {
    if (s.schoolId === fromId) {
      s.schoolId = toId
      moved = true
    }
  }
  if (moved) writeJSON(K_SCORES, scoresData)
  const data = getSchoolsRaw()
  data.schools = data.schools.filter(s => s.id !== fromId)
  writeJSON(K_SCHOOLS, data)
}

/** Delete a school. Its teams and their scores stay, just unlinked. */
export async function deleteSchool(id) {
  const teamsData = getTeamsRaw()
  let changed = false
  for (const t of teamsData.teams) {
    if (t.schoolId === id) {
      t.schoolId = null
      changed = true
    }
  }
  if (changed) writeJSON(K_TEAMS, teamsData)
  const data = getSchoolsRaw()
  data.schools = data.schools.filter(s => s.id !== id)
  writeJSON(K_SCHOOLS, data)
}

function updateSchool(id, patch) {
  const data = getSchoolsRaw()
  const idx = data.schools.findIndex(s => s.id === id)
  if (idx === -1) throw new Error('School not found')
  data.schools[idx] = { ...data.schools[idx], ...patch }
  writeJSON(K_SCHOOLS, data)
  return data.schools[idx]
}

/**
 * Link an unlinked team whose name exactly matches this school's ("link on
 * save" for a team created before the school existed). Skipped when the school
 * already has a team by that name, which would make two identical teams.
 */
function linkTeamsToSchool(schoolId) {
  const school = getSchoolsRaw().schools.find(s => s.id === schoolId)
  if (!school) return
  const data = getTeamsRaw()
  if (data.teams.some(t => t.schoolId === schoolId && t.normalized === school.normalized)) return
  const team = data.teams.find(t => !t.schoolId && t.normalized === school.normalized)
  if (!team) return
  Object.assign(team, { schoolId }, schoolColorsPatch(team, school))
  writeJSON(K_TEAMS, data)
}

/* ─── Events ─── */

export async function listEvents() {
  return [...getEventsRaw().events].sort((a, b) => b.startedAt - a.startedAt)
}

/** Same surface as the Firestore impl. localStorage is the source of truth, never a cache. */
export async function listEventsWithSource() {
  return { events: await listEvents(), fromCache: false }
}

/**
 * Events running right now, per the derived clock rules in event-status.js —
 * NOT a raw `status === 'open'` filter. A scheduled event becomes joinable at
 * its start time with no write; a forgotten one ages out instead of staying
 * joinable forever.
 */
export async function listOpenEvents() {
  const now = Date.now()
  return (await listEvents()).filter(e => effectivelyOpen(e, now))
}

export async function getEventById(id) {
  if (!id) return null
  return getEventsRaw().events.find(e => e.id === id) || null
}

/**
 * Create a new event.
 *
 * @param {string} name
 * @param {Object} [options]
 * @param {number|null} [options.scheduledStart] - if set, the event is
 *   created with status "scheduled" and starts at that timestamp; otherwise
 *   it opens immediately at now.
 * @param {number|null} [options.endsAt] - overrides the default 24h window.
 *   A multi-day event needs this, or it ages out overnight.
 * @param {string|null} [options.session] - session name (e.g. "Morning").
 * @param {string|null} [options.dayId] - shared by sessions created together;
 *   they roll up into one Day leaderboard (see eventDayKey in
 *   leaderboard-shared.js).
 */
export async function startEvent(name, options = {}) {
  const cleaned = String(name || '').trim() || 'Untitled Event'
  const { scheduledStart = null, endsAt = null, session = null, dayId = null } = options
  const data = getEventsRaw()
  const now = Date.now()
  const startedAt = scheduledStart || now
  const event = {
    id: genId(),
    name: cleaned,
    session: String(session || '').trim() || null,
    dayId: dayId || null,
    startedAt,
    scheduledStart: scheduledStart || null,
    endedAt: null,
    endsAt: endsAt || startedAt + DEFAULT_EVENT_DURATION_MS,
    status: scheduledStart && scheduledStart > now ? 'scheduled' : 'open',
    roster: [],
  }
  data.events.push(event)
  writeJSON(K_EVENTS, data)
  return event
}

/**
 * Promote a scheduled event early. Re-anchors `startedAt` to now (it was set to
 * the future scheduledStart) so the 24h window runs from the real start. Also
 * refuses to leave a lapsed `endsAt` behind, which would derive the event
 * straight back to "ended" on the next read.
 */
export async function openScheduledEvent(eventId) {
  const data = getEventsRaw()
  const idx = data.events.findIndex(e => e.id === eventId)
  if (idx === -1) throw new Error('Event not found')
  const now = Date.now()
  const ev = data.events[idx]
  const patch = { status: 'open' }
  if (typeof ev.startedAt === 'number' && ev.startedAt > now) {
    patch.startedAt = now
  }
  if (!(eventEndsAt(ev) > now)) {
    patch.endsAt = now + DEFAULT_EVENT_DURATION_MS
  }
  data.events[idx] = { ...ev, ...patch }
  writeJSON(K_EVENTS, data)
  return data.events[idx]
}

export async function endEvent(id) {
  const data = getEventsRaw()
  const idx = data.events.findIndex(e => e.id === id)
  if (idx === -1) throw new Error('Event not found')
  data.events[idx] = { ...data.events[idx], status: 'ended', endedAt: Date.now() }
  writeJSON(K_EVENTS, data)

  // If the ended event was active on this kiosk, clear that.
  if (getActiveEventId() === id) setActiveEventId(null)
  return data.events[idx]
}

/**
 * Re-open a previously ended event. Scores and roster are preserved (they
 * were never deleted on end), so setting the kiosk to this event will show
 * its prior leaderboard immediately. New scores write to the same eventId.
 *
 * Pushes `endsAt` forward — without this, reopening an event that aged out
 * would leave it instantly derived-ended again.
 */
export async function reopenEvent(id) {
  const data = getEventsRaw()
  const idx = data.events.findIndex(e => e.id === id)
  if (idx === -1) throw new Error('Event not found')
  const now = Date.now()
  data.events[idx] = {
    ...data.events[idx],
    status: 'open',
    endedAt: null,
    endsAt: now + DEFAULT_EVENT_DURATION_MS,
  }
  writeJSON(K_EVENTS, data)
  return data.events[idx]
}

/** Move when an event opens (see eventStartPatch). */
export async function setEventStart(id, startAt) {
  const data = getEventsRaw()
  const idx = data.events.findIndex(e => e.id === id)
  if (idx === -1) throw new Error('Event not found')
  const ev = data.events[idx]
  data.events[idx] = { ...ev, ...eventStartPatch(ev, startAt) }
  writeJSON(K_EVENTS, data)
  return data.events[idx]
}

/** Move an event's auto-end time. */
export async function setEventEndsAt(id, endsAt) {
  const data = getEventsRaw()
  const idx = data.events.findIndex(e => e.id === id)
  if (idx === -1) throw new Error('Event not found')
  data.events[idx] = { ...data.events[idx], endsAt }
  writeJSON(K_EVENTS, data)
  return data.events[idx]
}

/**
 * Delete an event AND all its tagged scores. A session's teams move to another
 * session of its Day first, since the Day shares one roster.
 */
export async function deleteEvent(id) {
  const data = getEventsRaw()
  const sibling = data.events.find(e => e.id !== id && dayEventIds(data.events, id).includes(e.id))
  const withdrawn = sibling ? [] : withdrawnFrom(data.events.find(e => e.id === id), getTeamsRaw().teams, data.events)
  if (sibling) sibling.roster = mergeDayRoster(data.events, sibling.id)
  data.events = data.events.filter(e => e.id !== id)
  writeJSON(K_EVENTS, data)

  const scoresData = getScoresRaw()
  scoresData.scores = scoresData.scores.filter(s => s.eventId !== id)
  writeJSON(K_SCORES, scoresData)
  for (const teamId of unusedTeams(withdrawn)) await deleteTeam(teamId)

  if (getActiveEventId() === id) setActiveEventId(null)
}

/* ─── Event Rosters ─── */

// Sessions of one Day share a roster, merged at read time (dayRoster in
// leaderboard-shared.js). Adding or approving writes only the session at hand;
// removing or unapproving has to reach every session that lists the team.

/**
 * Add a team to the active event's roster with status "pending". If the team
 * is already on the roster, this is a no-op (does not downgrade an approved
 * roster entry back to pending). An approved team that was taken off on a
 * device comes back approved.
 */
export async function addTeamToEventRoster(eventId, teamId) {
  const data = getEventsRaw()
  const idx = data.events.findIndex(e => e.id === eventId)
  if (idx === -1) throw new Error('Event not found')
  const ev = data.events[idx]
  ev.roster = ev.roster || []
  if (ev.roster.some(r => r.teamId === teamId && !r.removed)) return ev
  ev.roster.push({ teamId, status: 'pending', addedAt: Date.now() })
  writeJSON(K_EVENTS, data)
  return ev
}

/**
 * Admin removal: the team is off the roster and no longer approved for the
 * event. Its withdrawn marks on other events go too, so it stays in admin's lists.
 */
export async function removeTeamFromEventRoster(eventId, teamId) {
  updateDayRosters(eventId, roster => roster.filter(r => r.teamId !== teamId))
  const data = getEventsRaw()
  for (const ev of data.events) {
    ev.roster = (ev.roster || []).filter(r => !(r.teamId === teamId && isWithdrawnMark(r)))
  }
  writeJSON(K_EVENTS, data)
}

/** Roster-screen removal: an approved team stays approved (see takeOffRoster). */
export async function takeTeamOffRoster(eventId, teamId) {
  const approved = dayApprovedTeamIds(getEventsRaw().events, eventId).has(teamId)
  updateDayRosters(eventId, roster => takeOffRoster(roster, teamId, approved))
}

/** Apply `change` to the roster of every session in the Day. */
function updateDayRosters(eventId, change) {
  const data = getEventsRaw()
  const ids = dayEventIds(data.events, eventId)
  if (ids.length === 0) throw new Error('Event not found')
  for (const ev of data.events) if (ids.includes(ev.id)) ev.roster = change(ev.roster || [])
  writeJSON(K_EVENTS, data)
}

export async function approveTeamForEvent(eventId, teamId) {
  return updateRosterEntry(eventId, teamId, { status: 'approved' })
}

export async function unapproveTeamForEvent(eventId, teamId) {
  updateDayRosters(eventId, roster =>
    roster.map(r => (r.teamId === teamId ? { ...r, status: 'pending' } : r)))
}

function updateRosterEntry(eventId, teamId, patch) {
  const data = getEventsRaw()
  const eIdx = data.events.findIndex(e => e.id === eventId)
  if (eIdx === -1) throw new Error('Event not found')
  const ev = data.events[eIdx]
  ev.roster = ev.roster || []
  const rIdx = ev.roster.findIndex(r => r.teamId === teamId)
  if (rIdx === -1) {
    ev.roster.push({ teamId, status: patch.status || 'pending', addedAt: Date.now() })
  } else {
    ev.roster[rIdx] = { ...ev.roster[rIdx], ...patch }
  }
  writeJSON(K_EVENTS, data)
  return ev
}

/**
 * Returns the event's roster (shared by every session of its Day) joined to
 * team records.
 * @returns {Promise<Array<{ teamId, teamName, rosterStatus, teamStatus }>>}
 */
export async function getEventRoster(eventId) {
  const roster = dayRoster(getEventsRaw().events, eventId)
  return joinRoster({ roster }, getTeamsRaw().teams, getSchoolsRaw().schools, getTeamColors)
}

/* ─── Per-kiosk active event ─── */

/**
 * Per-kiosk active event setting. Sync getter so screens can read at render.
 */
export function getActiveEventId() {
  const v = localStorage.getItem(K_ACTIVE)
  return v || null
}

export function setActiveEventId(eventId) {
  if (eventId) localStorage.setItem(K_ACTIVE, eventId)
  else localStorage.removeItem(K_ACTIVE)
}

/* ─── Scores ─── */

/**
 * Record per-player scores for a game run. With `live`, the game is still
 * going, and later calls with the same runId update its scores in place. The
 * call without `live` settles the run; after that the runId is ignored.
 *
 * @param {Object} args
 * @param {string} args.gameId
 * @param {string} args.runId - stable id for this single game session
 * @param {{ playerName: string, teamId: string|null, points: number }[]} args.entries
 * @param {string|null} [args.eventId]
 * @param {boolean} [args.live]
 */
export async function recordScores({ gameId, runId, entries, eventId, live = false }) {
  if (!gameId) throw new Error('gameId required')
  if (!runId) throw new Error('runId required')
  if (!Array.isArray(entries)) throw new Error('entries must be an array')

  const data = getScoresRaw()
  const mine = new Map(data.scores.filter(s => s.runId === runId).map(s => [s.id, s]))
  if (discardedRuns.has(runId) || [...mine.values()].some(s => !s.live)) return
  const started = liveRuns.has(runId)
  if (live) liveRuns.add(runId)

  const ts = Date.now()
  const kioskId = getKioskId()
  entries.filter(e => e && typeof e.points === 'number').forEach((e, i) => {
    const id = `${runId}__${i}`
    // Update in place, so a team merged by an admin mid-game keeps its new
    // teamId. A score deleted mid-game comes back only with the final results.
    if (mine.has(id)) {
      Object.assign(mine.get(id), { points: Math.round(e.points), ts, live })
      return
    }
    if (live && started) return
    data.scores.push({
      id,
      runId,
      ts,
      gameId,
      playerName: String(e.playerName || ''),
      teamId: e.teamId || null,
      // School play (no event): the score counts for this school, with no team.
      schoolId: e.teamId ? null : (e.schoolId || null),
      points: Math.round(e.points),
      eventId: eventId || null,
      kioskId,
      live,
    })
  })
  writeJSON(K_SCORES, data)
}

const discardedRuns = new Set()
const liveRuns = new Set()

/** Delete a live run's scores: the player left the game and gave up its points. */
export async function discardRun(runId) {
  discardedRuns.add(runId)
  const data = getScoresRaw()
  data.scores = data.scores.filter(s => !(s.runId === runId && s.live))
  writeJSON(K_SCORES, data)
}

export async function listRecentScores(limit = 50) {
  const data = getScoresRaw()
  return data.scores.slice().sort((a, b) => b.ts - a.ts).slice(0, limit)
}

export async function deleteScore(id) {
  const data = getScoresRaw()
  data.scores = data.scores.filter(s => s.id !== id)
  writeJSON(K_SCORES, data)
}

/* ─── Leaderboards ─── */

/**
 * Aggregated leaderboard rows. See `aggregateLeaderboard` in
 * leaderboard-shared.js for scopes and row shape.
 *
 * @param {Object} args
 * @param {'event'|'day'|'month'|'all'} args.scope
 * @param {string} [args.eventId] - required for 'event' and 'day'
 * @param {'team'|'school'} [args.groupBy]
 */
export async function getLeaderboard(args = {}) {
  return aggregate(args)
}

function aggregate({ scope, eventId, groupBy = 'team' }) {
  return aggregateLeaderboard({
    teams: getTeamsRaw().teams,
    schools: getSchoolsRaw().schools,
    events: getEventsRaw().events,
    scores: getScoresRaw().scores,
    scope,
    eventId,
    groupBy,
    getPar: getGamePar,
    getColors: getTeamColors,
  })
}

/**
 * Live leaderboard, same surface as the Firestore impl: `onChange(getRows,
 * { fromCache })` now and after every write, in this tab or another. Returns a
 * function that stops the updates.
 */
export function watchLeaderboard(onChange) {
  const notify = () => onChange(args => aggregate(args), { fromCache: false })
  watchers.add(notify)
  window.addEventListener('storage', notify)
  notify()
  return () => {
    watchers.delete(notify)
    window.removeEventListener('storage', notify)
  }
}

/**
 * Call `onChange(name)` after a write to 'teams', 'schools', 'events', or
 * 'scores', in this tab or another. Returns a function that stops the updates.
 */
export function watchChanges(names, onChange) {
  const nameOf = { [K_TEAMS]: 'teams', [K_SCHOOLS]: 'schools', [K_EVENTS]: 'events', [K_SCORES]: 'scores' }
  const notify = (key) => { if (names.includes(nameOf[key])) onChange(nameOf[key]) }
  const onStorage = (e) => notify(e.key)
  watchers.add(notify)
  window.addEventListener('storage', onStorage)
  return () => {
    watchers.delete(notify)
    window.removeEventListener('storage', onStorage)
  }
}
