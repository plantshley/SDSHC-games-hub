/**
 * Leaderboard data layer — Phase 1B (Firebase Firestore + offline persistence).
 *
 * Drop-in replacement for leaderboard-api.local.js: every exported function has
 * the SAME name and signature, so game/screen code is untouched. The selector
 * in leaderboard-api.js chooses between this and the local impl via the
 * USE_FIRESTORE flag in src/firebase/config.js.
 *
 * Design notes:
 *  - Timestamps are plain `Date.now()` millis (not Firestore serverTimestamp).
 *    serverTimestamp resolves to null on offline writes until they sync, which
 *    would break offline sorting/month-filtering. Plain millis are written
 *    immediately and aggregate identically to the localStorage version.
 *  - Per-kiosk state (kiosk id, active event id) stays in localStorage — it's
 *    genuinely device-local even in Firebase mode, and several call sites read
 *    it synchronously at render time.
 *  - Event rosters live as an array field on each event doc (mirrors the local
 *    schema), so roster mutations are read-modify-write on the event doc.
 *  - Offline persistence is configured in src/firebase/init.js. Reads serve
 *    from cache when offline; writes queue and auto-sync on reconnect.
 *
 * Firestore collections:
 *   /teams/{teamId}    { name, normalized, status, schoolId?, color1, color2, createdAt, createdByKiosk }
 *   /schools/{id}      { name, normalized, status, createdAt, createdByKiosk }
 *   /events/{eventId}  { name, session?, startedAt, scheduledStart, endedAt, status, roster: [...] }
 *   /scores/{scoreId}  { runId, ts, gameId, playerName, teamId, schoolId?, points, eventId, kioskId, live? }
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit as fbLimit,
  writeBatch,
  onSnapshot,
  arrayUnion,
} from 'firebase/firestore'
import { getDb } from '../firebase/init.js'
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

const K_ACTIVE = 'sdshc-lb-active-event'
const K_KIOSK = 'sdshc-lb-kiosk-id'

const C_TEAMS = 'teams'
const C_SCHOOLS = 'schools'
const C_EVENTS = 'events'
const C_SCORES = 'scores'

const BATCH_LIMIT = 450 // Firestore hard cap is 500 ops/batch; stay under it.

/* ─── ID generation ─── */

function genId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

/* ─── Firestore read helpers ─── */

async function readAll(collName) {
  const snap = await getDocs(collection(getDb(), collName))
  return snap.docs.map(d => ({ id: d.id, ...d.data() }))
}

async function readDoc(collName, id) {
  if (!id) return null
  const snap = await getDoc(doc(getDb(), collName, id))
  return snap.exists() ? { id: snap.id, ...snap.data() } : null
}

/* ─── Firestore write helper ─── */

/**
 * Await a write only when online. With offline persistence, a write applies to
 * the local cache immediately but its promise does NOT settle until reconnect —
 * so awaiting it offline hangs the caller indefinitely. Offline we let the write
 * replay in the background (logging failures) and resolve right away, so flows
 * that need to continue (team create → tag a score, roster add) don't block.
 * Online behaviour is unchanged: we await, surfacing real write errors.
 */
function settleWrite(writePromise) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    writePromise.catch(err => console.error('offline write (queued) failed', err))
    return Promise.resolve()
  }
  return writePromise
}

/**
 * Delete a list of doc refs in chunks under the per-batch cap.
 */
async function deleteRefsInChunks(refs) {
  for (let i = 0; i < refs.length; i += BATCH_LIMIT) {
    const batch = writeBatch(getDb())
    for (const ref of refs.slice(i, i + BATCH_LIMIT)) batch.delete(ref)
    await settleWrite(batch.commit())
  }
}

/* ─── Cache warm-up ─── */

/**
 * Pre-load teams/events/scores into the offline cache. Firestore only caches
 * what's been queried, so call this once while online before going offline
 * (e.g. on Advanced Mode entry / first leaderboard open). No-op-safe to call
 * repeatedly. See docs/pwa_kiosk_guide.md §4.
 */
export async function warmLeaderboardCache() {
  await Promise.all([readAll(C_TEAMS), readAll(C_SCHOOLS), readAll(C_EVENTS), readAll(C_SCORES)])
}

/* ─── Kiosk identity (device-local) ─── */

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
 * Look up a team by name + school; return it if found (any status), else
 * create one with status "pending". See `resolveTeamIdentity` in
 * leaderboard-shared.js for how `schoolId` and `autoMatch` pick the team.
 * `colors` sets the accent pair on creation; omitted → the matched school's
 * colors, or with no school a deterministic pair derived from the new id.
 * Existing teams are returned unchanged (colors never overwritten here).
 * `colorsPicked` records that someone chose `colors` by hand, so setting the
 * team's school later leaves them alone (schoolColorsPatch in team-colors.js).
 *
 * Offline caveat: the name lookup only sees teams already in the local cache,
 * so two devices inventing the same name offline can create duplicates — clean
 * up with admin merge/rename. Single-kiosk-per-event is unaffected.
 */
export async function getOrCreateTeam(name, colors, { schoolId = null, autoMatch = false, colorsPicked = false } = {}) {
  const cleaned = String(name || '').trim()
  if (!cleaned) throw new Error('Team name required')

  const norm = normalizeName(cleaned)
  const [sameName, schools] = await Promise.all([
    teamsNamed(norm),
    autoMatch || (schoolId && !colors) ? readAll(C_SCHOOLS) : [],
  ])
  const resolved = resolveTeamIdentity({ name: cleaned, teams: sameName, schools, schoolId, autoMatch })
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
  // settleWrite: offline this returns the client-generated id immediately
  // (the doc is cached + replays on reconnect) instead of hanging on the write,
  // so a team created offline can still tag scores. Online it awaits as before.
  await settleWrite(setDoc(doc(getDb(), C_TEAMS, id), newTeam))
  return { teamId: id, status: newTeam.status, name: newTeam.name, schoolId: newTeam.schoolId }
}

/** Every team sharing a normalized name (any school). */
async function teamsNamed(norm) {
  const snap = await getDocs(query(collection(getDb(), C_TEAMS), where('normalized', '==', norm)))
  return snap.docs.map(d => ({ id: d.id, ...d.data() }))
}

export async function listApprovedTeams() {
  return (await readAll(C_TEAMS)).filter(t => t.status === 'approved')
}

export async function listPendingTeams() {
  return (await readAll(C_TEAMS)).filter(t => t.status === 'pending')
}

export async function listAllTeams() {
  return readAll(C_TEAMS)
}

/** Every team but the withdrawn ones (withdrawnTeamIds). One with scores stays listed. */
export async function listAdminTeams() {
  const [teams, events] = await Promise.all([readAll(C_TEAMS), readAll(C_EVENTS)])
  const gone = new Set(await unusedTeams(withdrawnTeamIds(teams, events)))
  return teams.filter(t => !gone.has(t.id))
}

async function unusedTeams(ids) {
  const scored = new Set()
  for (let i = 0; i < ids.length; i += 30) { // the most an `in` query takes
    const snap = await getDocs(query(collection(getDb(), C_SCORES), where('teamId', 'in', ids.slice(i, i + 30))))
    for (const d of snap.docs) scored.add(d.data().teamId)
  }
  return ids.filter(id => !scored.has(id))
}

export async function getTeamById(id) {
  return readDoc(C_TEAMS, id)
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
  const self = await readDoc(C_TEAMS, id)
  if (!self) throw new Error('Team not found')
  // If another team at the SAME school already uses this name, merge into it.
  // Same name at a different school is a different team.
  const collision = (await teamsNamed(norm)).find(t =>
    t.id !== id && (t.schoolId || null) === (self.schoolId || null)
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
  const self = await readDoc(C_TEAMS, id)
  if (!self) throw new Error('Team not found')
  const collision = (await teamsNamed(self.normalized)).find(t =>
    t.id !== id && (t.schoolId || null) === sid
  )
  if (collision) {
    await mergeTeams(id, collision.id)
    return collision
  }
  const [school, previous] = await Promise.all([readDoc(C_SCHOOLS, sid), readDoc(C_SCHOOLS, self.schoolId)])
  return updateTeam(id, { schoolId: sid, ...schoolColorsPatch(self, school, previous) })
}

async function updateTeam(id, patch) {
  const ref = doc(getDb(), C_TEAMS, id)
  const snap = await getDoc(ref)
  if (!snap.exists()) throw new Error('Team not found')
  await settleWrite(updateDoc(ref, patch))
  return { id, ...snap.data(), ...patch }
}

/**
 * Delete a team and ALL its score entries AND its entries in every event's
 * roster (mirrors local impl — prevents orphan roster refs and "zombie"
 * teams reappearing when a name is re-typed).
 */
export async function deleteTeam(id) {
  await settleWrite(deleteDoc(doc(getDb(), C_TEAMS, id)))

  const scoreSnap = await getDocs(
    query(collection(getDb(), C_SCORES), where('teamId', '==', id))
  )
  await deleteRefsInChunks(scoreSnap.docs.map(d => d.ref))

  const events = await readAll(C_EVENTS)
  for (const ev of events) {
    if (ev.roster && ev.roster.some(r => r.teamId === id)) {
      await settleWrite(updateDoc(doc(getDb(), C_EVENTS, ev.id), {
        roster: ev.roster.filter(r => r.teamId !== id),
      }))
    }
  }
}

/**
 * Rename `fromId` into `toId`: all scores re-tagged, every event roster
 * re-pointed, source team removed. Mirroring `deleteTeam`'s roster sweep keeps
 * a merge from leaving an orphaned "(deleted team)" entry behind and carries
 * the loser's event approval onto the merged team.
 */
export async function mergeTeams(fromId, toId) {
  if (fromId === toId) return
  const fromRef = doc(getDb(), C_TEAMS, fromId)
  const [fromSnap, toSnap] = await Promise.all([getDoc(fromRef), getDoc(doc(getDb(), C_TEAMS, toId))])
  if (!fromSnap.exists() || !toSnap.exists()) throw new Error('Team not found')

  const scoreSnap = await getDocs(
    query(collection(getDb(), C_SCORES), where('teamId', '==', fromId))
  )
  for (let i = 0; i < scoreSnap.docs.length; i += BATCH_LIMIT) {
    const batch = writeBatch(getDb())
    for (const d of scoreSnap.docs.slice(i, i + BATCH_LIMIT)) {
      batch.update(d.ref, { teamId: toId })
    }
    await settleWrite(batch.commit())
  }

  const events = await readAll(C_EVENTS)
  for (const ev of events) {
    const next = reconcileRoster(ev.roster, fromId, toId)
    if (next) {
      await settleWrite(updateDoc(doc(getDb(), C_EVENTS, ev.id), { roster: next }))
    }
  }

  const patch = survivorPatch(fromSnap.data(), { id: toId, ...toSnap.data() }, events)
  if (Object.keys(patch).length) await settleWrite(updateDoc(doc(getDb(), C_TEAMS, toId), patch))

  await settleWrite(deleteDoc(fromRef))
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
 *
 * Offline caveat (same as teams): the name lookup only sees cached schools, so
 * a device offline with a cold cache can create a duplicate pending school.
 * Clean up with admin Merge into….
 * @returns {Promise<{ schoolId: string, status: string, name: string }>}
 */
export async function getOrCreateSchool(name) {
  const cleaned = String(name || '').trim()
  if (!cleaned) throw new Error('School name required')
  const norm = normalizeName(cleaned)
  const snap = await getDocs(
    query(collection(getDb(), C_SCHOOLS), where('normalized', '==', norm), fbLimit(1))
  )
  if (!snap.empty) {
    const d = snap.docs[0]
    const s = d.data()
    return { schoolId: d.id, status: s.status, name: s.name }
  }
  const id = genId()
  const school = {
    name: cleaned,
    normalized: norm,
    status: 'pending',
    createdAt: Date.now(),
    createdByKiosk: getKioskId(),
  }
  // settleWrite: offline, the id is usable right away and the doc replays later.
  await settleWrite(setDoc(doc(getDb(), C_SCHOOLS, id), school))
  return { schoolId: id, status: school.status, name: school.name }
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
  return (await readAll(C_SCHOOLS)).filter(s => s.status === 'approved')
}

export async function listPendingSchools() {
  return (await readAll(C_SCHOOLS)).filter(s => s.status === 'pending')
}

export async function listAllSchools() {
  return readAll(C_SCHOOLS)
}

export async function getSchoolById(id) {
  return readDoc(C_SCHOOLS, id)
}

export async function approveSchool(id) {
  const updated = await updateSchool(id, { status: 'approved' })
  await linkTeamsToSchool(updated)
  return updated
}

export async function setSchoolColors(id, color1, color2) {
  return updateSchool(id, { color1, color2 })
}

export async function renameSchool(id, newName) {
  const cleaned = String(newName || '').trim()
  if (!cleaned) throw new Error('Name required')
  const norm = normalizeName(cleaned)
  const snap = await getDocs(
    query(collection(getDb(), C_SCHOOLS), where('normalized', '==', norm))
  )
  const collision = snap.docs.find(d => d.id !== id)
  if (collision) {
    await mergeSchools(id, collision.id)
    return { id: collision.id, ...collision.data() }
  }
  return updateSchool(id, { name: cleaned, normalized: norm })
}

/**
 * Fold `fromId` into `toId`: every team re-pointed, source school removed. A
 * team that now collides by name with a team already at `toId` merges into it.
 */
export async function mergeSchools(fromId, toId) {
  if (fromId === toId) return
  const [from, to] = await Promise.all([readDoc(C_SCHOOLS, fromId), readDoc(C_SCHOOLS, toId)])
  if (!from || !to) throw new Error('School not found')
  const snap = await getDocs(query(collection(getDb(), C_TEAMS), where('schoolId', '==', fromId)))
  for (const d of snap.docs) await setTeamSchool(d.id, toId)
  // School-play scores (no team) carry the school directly.
  const scoreSnap = await getDocs(query(collection(getDb(), C_SCORES), where('schoolId', '==', fromId)))
  for (let i = 0; i < scoreSnap.docs.length; i += BATCH_LIMIT) {
    const batch = writeBatch(getDb())
    for (const d of scoreSnap.docs.slice(i, i + BATCH_LIMIT)) batch.update(d.ref, { schoolId: toId })
    await settleWrite(batch.commit())
  }
  await settleWrite(deleteDoc(doc(getDb(), C_SCHOOLS, fromId)))
}

/** Delete a school. Its teams and their scores stay, just unlinked. */
export async function deleteSchool(id) {
  const snap = await getDocs(query(collection(getDb(), C_TEAMS), where('schoolId', '==', id)))
  for (let i = 0; i < snap.docs.length; i += BATCH_LIMIT) {
    const batch = writeBatch(getDb())
    for (const d of snap.docs.slice(i, i + BATCH_LIMIT)) batch.update(d.ref, { schoolId: null })
    await settleWrite(batch.commit())
  }
  await settleWrite(deleteDoc(doc(getDb(), C_SCHOOLS, id)))
}

async function updateSchool(id, patch) {
  const ref = doc(getDb(), C_SCHOOLS, id)
  const snap = await getDoc(ref)
  if (!snap.exists()) throw new Error('School not found')
  await settleWrite(updateDoc(ref, patch))
  return { id, ...snap.data(), ...patch }
}

/**
 * Link an unlinked team whose name exactly matches this school's ("link on
 * save" for a team created before the school existed). Skipped when the school
 * already has a team by that name, which would make two identical teams.
 */
async function linkTeamsToSchool(school) {
  const sameName = await teamsNamed(school.normalized)
  if (sameName.some(t => t.schoolId === school.id)) return
  const team = sameName.find(t => !t.schoolId)
  if (!team) return
  await settleWrite(updateDoc(doc(getDb(), C_TEAMS, team.id), {
    schoolId: school.id,
    ...schoolColorsPatch(team, school),
  }))
}

/* ─── Events ─── */

export async function listEvents() {
  return (await listEventsWithSource()).events
}

/**
 * listEvents plus whether the result came from the local cache. An empty list
 * from the SERVER means every event really was deleted; an empty list from a
 * cold offline cache means nothing. Event auto-join needs to tell them apart.
 */
export async function listEventsWithSource() {
  const snap = await getDocs(collection(getDb(), C_EVENTS))
  const events = snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .sort((a, b) => b.startedAt - a.startedAt)
  return { events, fromCache: snap.metadata.fromCache }
}

/**
 * Events running right now, per the derived clock rules in event-status.js —
 * NOT a raw `status === 'open'` filter. This is what lets a scheduled event
 * become joinable at its start time without anyone writing to it, and what
 * keeps a forgotten event from staying joinable forever.
 */
export async function listOpenEvents() {
  const now = Date.now()
  return (await listEvents()).filter(e => effectivelyOpen(e, now))
}

export async function getEventById(id) {
  return readDoc(C_EVENTS, id)
}

/**
 * Create a new event. With `options.scheduledStart` in the future, the event
 * is created "scheduled"; otherwise it opens immediately. `options.endsAt`
 * overrides the default 24h window (a multi-day event needs this, or it would
 * age out overnight). `options.session` names a session (e.g. "Morning");
 * sessions created together share `options.dayId` and roll up into one Day
 * leaderboard (see eventDayKey in leaderboard-shared.js).
 */
export async function startEvent(name, options = {}) {
  const cleaned = String(name || '').trim() || 'Untitled Event'
  const { scheduledStart = null, endsAt = null, session = null, dayId = null } = options
  const now = Date.now()
  const id = genId()
  const startedAt = scheduledStart || now
  const event = {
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
  await settleWrite(setDoc(doc(getDb(), C_EVENTS, id), event))
  return { id, ...event }
}

/**
 * Promote a scheduled event early. Re-anchors `startedAt` to now (it was set to
 * the future scheduledStart) so the 24h window runs from the real start, not
 * from a time that hasn't happened. Also refuses to leave a lapsed `endsAt`
 * behind, which would derive the event straight back to "ended" on the next read.
 */
export async function openScheduledEvent(eventId) {
  const now = Date.now()
  const ev = await readDoc(C_EVENTS, eventId)
  const patch = { status: 'open' }
  if (ev && typeof ev.startedAt === 'number' && ev.startedAt > now) {
    patch.startedAt = now
  }
  if (!ev || !(eventEndsAt(ev) > now)) {
    patch.endsAt = now + DEFAULT_EVENT_DURATION_MS
  }
  return updateEvent(eventId, patch)
}

export async function endEvent(id) {
  const updated = await updateEvent(id, { status: 'ended', endedAt: Date.now() })
  if (getActiveEventId() === id) setActiveEventId(null)
  return updated
}

/**
 * Re-open an ended event. Pushes `endsAt` forward — without this, reopening an
 * event that aged out would leave it instantly derived-ended again.
 */
export async function reopenEvent(id) {
  const now = Date.now()
  return updateEvent(id, {
    status: 'open',
    endedAt: null,
    endsAt: now + DEFAULT_EVENT_DURATION_MS,
  })
}

/** Move when an event opens (see eventStartPatch). Admin-only per firestore.rules. */
export async function setEventStart(id, startAt) {
  const ev = await readDoc(C_EVENTS, id)
  if (!ev) throw new Error('Event not found')
  return updateEvent(id, eventStartPatch(ev, startAt))
}

/** Move an event's auto-end time (admin-only per firestore.rules). */
export async function setEventEndsAt(id, endsAt) {
  return updateEvent(id, { endsAt })
}

/**
 * Delete an event AND all its tagged scores. A session's teams move to another
 * session of its Day first, since the Day shares one roster.
 */
export async function deleteEvent(id) {
  const [events, teams] = await Promise.all([readAll(C_EVENTS), readAll(C_TEAMS)])
  const sibling = dayEventIds(events, id).find(other => other !== id)
  const withdrawn = sibling ? [] : withdrawnFrom(events.find(e => e.id === id), teams, events)
  if (sibling) {
    await settleWrite(updateDoc(doc(getDb(), C_EVENTS, sibling), { roster: mergeDayRoster(events, sibling) }))
  }
  await settleWrite(deleteDoc(doc(getDb(), C_EVENTS, id)))

  const scoreSnap = await getDocs(
    query(collection(getDb(), C_SCORES), where('eventId', '==', id))
  )
  await deleteRefsInChunks(scoreSnap.docs.map(d => d.ref))
  for (const teamId of await unusedTeams(withdrawn)) await deleteTeam(teamId)

  if (getActiveEventId() === id) setActiveEventId(null)
}

async function updateEvent(id, patch) {
  const ref = doc(getDb(), C_EVENTS, id)
  const snap = await getDoc(ref)
  if (!snap.exists()) throw new Error('Event not found')
  await settleWrite(updateDoc(ref, patch))
  return { id, ...snap.data(), ...patch }
}

/* ─── Event Rosters (array field on the event doc) ─── */

// Sessions of one Day share a roster, merged at read time (dayRoster in
// leaderboard-shared.js). Adding or approving writes only the session at hand;
// removing or unapproving has to reach every session that lists the team.

export async function addTeamToEventRoster(eventId, teamId) {
  const ev = await readDoc(C_EVENTS, eventId)
  if (!ev) throw new Error('Event not found')
  const roster = ev.roster || []
  // An entry marked `removed` doesn't count as listed: a second one puts the
  // team back on, and it stays approved (see dayRoster).
  if (roster.some(r => r.teamId === teamId && !r.removed)) return ev
  const entry = { teamId, status: 'pending', addedAt: Date.now() }
  // arrayUnion appends on the server, so several devices adding teams at once
  // can't overwrite each other's, even one that was offline for a while. (Two
  // adding the SAME team can leave two entries; dayRoster merges them.)
  // settleWrite: don't hang on the roster write offline — the cache reflects it
  // immediately (so getEventRoster reads it back) and it replays on reconnect.
  await settleWrite(updateDoc(doc(getDb(), C_EVENTS, eventId), { roster: arrayUnion(entry) }))
  return { ...ev, roster: [...roster, entry] }
}

/**
 * Admin removal: the team is off the roster and no longer approved for the
 * event. Its withdrawn marks on other events go too, so it stays in admin's lists.
 */
export async function removeTeamFromEventRoster(eventId, teamId) {
  const events = await readAll(C_EVENTS)
  await updateDayRosters(eventId, teamId, roster => roster.filter(r => r.teamId !== teamId), events)
  const day = dayEventIds(events, eventId)
  const marked = (r) => r.teamId === teamId && isWithdrawnMark(r)
  for (const ev of events) {
    if (day.includes(ev.id) || !(ev.roster || []).some(marked)) continue
    await settleWrite(updateDoc(doc(getDb(), C_EVENTS, ev.id), { roster: ev.roster.filter(r => !marked(r)) }))
  }
}

/** Roster-screen removal: an approved team stays approved (see takeOffRoster). */
export async function takeTeamOffRoster(eventId, teamId) {
  const events = await readAll(C_EVENTS)
  const approved = dayApprovedTeamIds(events, eventId).has(teamId)
  await updateDayRosters(eventId, teamId, roster => takeOffRoster(roster, teamId, approved), events)
}

/** Apply `change` to the roster of each session in the Day that lists the team. */
async function updateDayRosters(eventId, teamId, change, events) {
  events = events || await readAll(C_EVENTS)
  const ids = dayEventIds(events, eventId)
  if (ids.length === 0) throw new Error('Event not found')
  for (const ev of events) {
    if (!ids.includes(ev.id) || !(ev.roster || []).some(r => r.teamId === teamId)) continue
    await settleWrite(updateDoc(doc(getDb(), C_EVENTS, ev.id), { roster: change(ev.roster) }))
  }
}

export async function approveTeamForEvent(eventId, teamId) {
  return updateRosterEntry(eventId, teamId, { status: 'approved' })
}

export async function unapproveTeamForEvent(eventId, teamId) {
  await updateDayRosters(eventId, teamId, roster =>
    roster.map(r => (r.teamId === teamId ? { ...r, status: 'pending' } : r)))
}

async function updateRosterEntry(eventId, teamId, patch) {
  const ev = await readDoc(C_EVENTS, eventId)
  if (!ev) throw new Error('Event not found')
  const roster = ev.roster || []
  const rIdx = roster.findIndex(r => r.teamId === teamId)
  if (rIdx === -1) {
    roster.push({ teamId, status: patch.status || 'pending', addedAt: Date.now() })
  } else {
    roster[rIdx] = { ...roster[rIdx], ...patch }
  }
  await settleWrite(updateDoc(doc(getDb(), C_EVENTS, eventId), { roster }))
  return { ...ev, roster }
}

/**
 * Returns the event's roster (shared by every session of its Day) joined to
 * team records.
 */
export async function getEventRoster(eventId) {
  const [events, teams, schools] = await Promise.all([
    readAll(C_EVENTS),
    readAll(C_TEAMS),
    readAll(C_SCHOOLS),
  ])
  return joinRoster({ roster: dayRoster(events, eventId) }, teams, schools, getTeamColors)
}

/* ─── Per-kiosk active event (device-local) ─── */

export function getActiveEventId() {
  return localStorage.getItem(K_ACTIVE) || null
}

export function setActiveEventId(eventId) {
  if (eventId) localStorage.setItem(K_ACTIVE, eventId)
  else localStorage.removeItem(K_ACTIVE)
}

/* ─── Scores ─── */

// Runs this page has written: runId → { state: 'live' | 'final', count }.
const runs = new Map()

/**
 * Record per-player scores for a run. Idempotent via deterministic doc ids
 * (`{runId}__{i}`): re-calling with the same runId overwrites the same docs
 * instead of duplicating. A guard read short-circuits the common repeat.
 *
 * With `live`, the game is still going: the docs are marked `live: true` and
 * later calls update them in place, so the leaderboard moves during play. The
 * call without `live` settles the run. firestore.rules lets a kiosk change a
 * score only while it is live, and only its points, so a settled score is
 * locked. Updates send just those fields: a team merged by an admin mid-game
 * keeps its new teamId.
 */
export async function recordScores({ gameId, runId, entries, eventId, live = false }) {
  if (!gameId) throw new Error('gameId required')
  if (!runId) throw new Error('runId required')
  if (!Array.isArray(entries)) throw new Error('entries must be an array')

  const valid = entries.filter(e => e && typeof e.points === 'number')
  if (valid.length === 0) return
  const run = runs.get(runId)
  if (run && run.state === 'final') return
  // Set before any await, so a save that overlaps this one sees it.
  runs.set(runId, { state: live ? 'live' : 'final', count: valid.length })

  const ts = Date.now()
  const scoreRef = (i) => doc(getDb(), C_SCORES, `${runId}__${i}`)

  // Which entries still need a full write. Updates go one by one, not as a
  // batch: an admin can delete one of these scores mid-game, and that must not
  // block the others.
  let missing = valid.map((_, i) => i)
  if (run) {
    const results = await Promise.allSettled(valid.map((e, i) =>
      updateDoc(scoreRef(i), { points: Math.round(e.points), ts, live })))
    missing = missing.filter(i => results[i].status === 'rejected')
    if (missing.length === 0) return
    console.warn('live score update failed', results[missing[0]].reason)
    // The finished run writes these in full below.
    if (live) return
  }

  // Idempotency guard: if the first entry of this run already exists, skip.
  // Wrapped in try/catch because getDoc throws offline ("client is offline")
  // for a doc id the cache has never seen — which a fresh runId always is.
  // The guard is only an optimization: the deterministic doc ids (`{runId}__{i}`)
  // + set() below keep the write idempotent on replay regardless, so when the
  // guard can't run (offline) we skip it and queue the write instead of
  // aborting — otherwise every score earned offline would be silently lost.
  // A run this page started live needs no guard (its docs are expected).
  if (!run && !live) try {
    const firstExisting = await getDoc(scoreRef(0))
    if (firstExisting.exists()) return
  } catch {
    // Intentionally broad: the guard is only an optimization, so fail OPEN on
    // ANY getDoc error (offline throws for an uncached id — that must never
    // abort the write, or offline scores are lost). Deterministic ids + set()
    // keep replay idempotent, and a genuine error (e.g. permission-denied)
    // still surfaces when batch.commit() runs below.
  }

  const kioskId = getKioskId()
  const batch = writeBatch(getDb())
  missing.forEach((i) => {
    const e = valid[i]
    batch.set(scoreRef(i), {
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
  await batch.commit()
}

/** Delete a live run's scores: the player left the game and gave up its points. */
export async function discardRun(runId) {
  const run = runs.get(runId)
  if (!run || run.state !== 'live') return
  runs.set(runId, { ...run, state: 'final' })
  // One by one: deleting a score an admin already deleted is refused, and that
  // must not keep the others.
  const deletes = Array.from({ length: run.count }, (_, i) =>
    deleteDoc(doc(getDb(), C_SCORES, `${runId}__${i}`))
      .catch(err => console.warn('live score delete failed', err)))
  await settleWrite(Promise.all(deletes))
}

export async function listRecentScores(limit = 50) {
  const snap = await getDocs(
    query(collection(getDb(), C_SCORES), orderBy('ts', 'desc'), fbLimit(limit))
  )
  return snap.docs.map(d => ({ id: d.id, ...d.data() }))
}

export async function deleteScore(id) {
  await settleWrite(deleteDoc(doc(getDb(), C_SCORES, id)))
}

/* ─── Leaderboards ─── */

/**
 * Aggregated leaderboard rows. See `aggregateLeaderboard` in
 * leaderboard-shared.js for scopes and row shape. Computed at read time so
 * changing a `par` re-normalizes the whole history.
 */
export async function getLeaderboard({ scope, eventId, groupBy = 'team' } = {}) {
  const [teams, schools, events, scores] = await Promise.all([
    readAll(C_TEAMS),
    readAll(C_SCHOOLS),
    readAll(C_EVENTS),
    readAll(C_SCORES),
  ])
  return aggregate({ teams, schools, events, scores }, { scope, eventId, groupBy })
}

function aggregate(data, { scope, eventId, groupBy = 'team' }) {
  return aggregateLeaderboard({
    ...data,
    scope,
    eventId,
    groupBy,
    getPar: getGamePar,
    getColors: getTeamColors,
  })
}

/**
 * Live leaderboard. Calls `onChange(getRows, { fromCache })` once everything
 * has loaded and again on every change, from this device or another.
 * `getRows({ scope, eventId, groupBy })` aggregates what has already arrived,
 * so switching tabs costs no reads. `fromCache` is true until the server has
 * answered. Returns a function that stops the updates.
 */
export function watchLeaderboard(onChange, onError) {
  const data = {}
  const cached = {}
  const names = { teams: C_TEAMS, schools: C_SCHOOLS, events: C_EVENTS, scores: C_SCORES }
  const keys = Object.keys(names)
  const stops = keys.map(key =>
    onSnapshot(
      collection(getDb(), names[key]),
      { includeMetadataChanges: true },
      snap => {
        data[key] = snap.docs.map(d => ({ id: d.id, ...d.data() }))
        cached[key] = snap.metadata.fromCache
        if (keys.every(k => data[k])) {
          onChange(args => aggregate(data, args), { fromCache: keys.some(k => cached[k]) })
        }
      },
      onError
    )
  )
  return () => stops.forEach(stop => stop())
}

/**
 * Call `onChange(name)` whenever a named collection ('teams', 'schools',
 * 'events', 'scores') changes, from this device or another. The first load
 * doesn't count as a change. Scores watch only the newest 50, so a long history
 * isn't read again. Returns a function that stops the updates.
 */
export function watchChanges(names, onChange) {
  const sources = {
    teams: () => collection(getDb(), C_TEAMS),
    schools: () => collection(getDb(), C_SCHOOLS),
    events: () => collection(getDb(), C_EVENTS),
    scores: () => query(collection(getDb(), C_SCORES), orderBy('ts', 'desc'), fbLimit(50)),
  }
  const stops = names.map(name => {
    let first = true
    return onSnapshot(
      sources[name](),
      () => {
        if (first) first = false
        else onChange(name)
      },
      err => console.error(`live ${name} updates stopped`, err)
    )
  })
  return () => stops.forEach(stop => stop())
}
