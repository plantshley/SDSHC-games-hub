/**
 * School picker: the shared combobox plus school-specific behavior. Used on the
 * roster screen and in the admin Manage Teams modal.
 *
 *   - "None" is pinned first and selected initially.
 *   - Typing filters approved schools. Pending schools never appear here.
 *   - The last row offers "Add “…” as a new school" when nothing matches
 *     exactly. Enter does the same. The new school is created pending, or
 *     approved with `approveNew` (admin).
 *   - suggestFrom(teamName) auto-selects the single best fuzzy match while the
 *     picker is in auto mode. Any manual pick (None included) ends auto mode
 *     until reset(), so later typing in the team name can't override it.
 *   - Whatever the picker shows is what gets saved. Callers await commit()
 *     before reading getValue(), so a half-finished pick can't be skipped.
 */

import { attachCombobox } from './combobox.js'
import { suggestSchool } from './school-match.js'
import { listApprovedSchools, getOrCreateSchool, createApprovedSchool } from './leaderboard-api.js'
import { normalizeName } from './leaderboard-shared.js'
import { getTeamColors } from './team-colors.js'
import { isClean } from './profanity.js'

const NONE = { value: null, label: 'None' }

// Stand-in label for a team's school that isn't approved yet. The real name
// stays off kiosk screens until an admin approves it.
const UNAPPROVED_LABEL = 'School awaiting approval'

/**
 * @param {Object} [opts]
 * @param {string} [opts.inputClass] - class for the text input (matches the host form)
 * @param {boolean} [opts.approveNew] - admin only: a school added here is approved right away
 * @param {() => void} [opts.onEnter] - Enter settled the field (picked, added, or left as is)
 * @param {(value: { schoolId: string|null, schoolName: string, colors: { color1: string, color2: string }|null }) => void} [opts.onChange]
 * @returns {{
 *   el: HTMLElement,
 *   getValue: () => { schoolId: string|null, schoolName: string, colors: { color1: string, color2: string }|null },
 *   setValue: (school: { id: string, name?: string, pending?: boolean }|null, manual?: boolean) => void,
 *   suggestFrom: (teamName: string) => void,
 *   commit: () => Promise<void>,
 *   reset: () => void,
 *   refresh: () => Promise<void>,
 *   focus: () => void,
 * }}
 */
export function createSchoolPicker({ inputClass = 'adv-roster-input', approveNew = false, onChange, onEnter } = {}) {
  const el = document.createElement('div')
  el.className = 'adv-school-picker'
  el.innerHTML = `
    <input class="${inputClass} adv-school-input" maxlength="40" spellcheck="false"
      autocomplete="off" placeholder="None (type to search or add a new school)" aria-label="School" />
    <p class="adv-school-note" aria-live="polite"></p>
  `
  const input = el.querySelector('input')
  const note = el.querySelector('.adv-school-note')

  let schools = []        // approved schools, sorted by name
  let candidates = []     // last fuzzy candidates, floated to the top of the list
  let selected = null     // { id, name, pending? } | null (None)
  let manual = false
  let lastTeamName = ''   // re-suggested once the school list first loads
  let inflight = null     // an "Add new school" still being saved
  let listRead = false    // `schools` holds a real list, not a failed load

  const combo = attachCombobox(input, {
    pinned: NONE,
    getOptions: () => schools.map(s => ({ value: s.id, label: s.name, school: s })),
    order: (options, query) => {
      if (query || candidates.length === 0) return options
      const rank = new Map(candidates.map((c, i) => [c.id, i]))
      return [...options].sort((a, b) => (rank.get(a.value) ?? 1e9) - (rank.get(b.value) ?? 1e9))
    },
    getAction: (query) => {
      if (!query) return null
      const norm = normalizeName(query)
      if (schools.some(s => s.normalized === norm)) return null
      return { label: `Add “${query}” as a new school` }
    },
    onSelect: (option, byKey) => {
      manual = true
      setSelected(option.value ? { id: option.value, name: option.label } : null)
      leave(byKey)
    },
    onAction: startAdd,
  })

  /** Done with the field. After Enter, the host may move on to its next one. */
  function leave(byKey) {
    const here = document.activeElement === input
    input.blur()
    if (here && byKey && onEnter) onEnter()
  }

  function startAdd(query, byKey) {
    if (inflight) return
    inflight = addSchool(query, byKey).finally(() => { inflight = null })
  }

  // Enter with no row highlighted (the combobox handles that case first) picks
  // the school with exactly this name, or adds it as a new one.
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    if (e.repeat) return // still held down from the field before
    const typed = input.value.trim()
    const known = !typed || typed === selected?.name || schools.some(s => s.normalized === normalizeName(typed))
    if (known) {
      leave(true)
      return
    }
    combo.close()
    startAdd(typed, true)
  })

  async function addApproved(query) {
    const school = await createApprovedSchool(query)
    return { schoolId: school.id, status: school.status, name: school.name }
  }

  async function addSchool(query, byKey) {
    if (!isClean(query)) {
      setNote("That name isn't allowed. Try another.", 'error')
      input.value = query
      return
    }
    try {
      const res = approveNew ? await addApproved(query) : await getOrCreateSchool(query)
      if (res.status === 'hidden') {
        // Moderated away. Don't let a kiosk quietly reattach teams to it.
        setNote("That school isn't available. Pick another or choose None.", 'error')
        paint(false)
        return
      }
      manual = true
      const approved = res.status === 'approved'
      setSelected({ id: res.schoolId, name: res.name, pending: !approved })
      if (approved) await refresh()
      leave(byKey)
    } catch (err) {
      console.error('add school failed', err)
      setNote('Could not add that school. Try again.', 'error')
      input.blur()
    }
  }

  input.addEventListener('focus', () => input.select())
  // Search text isn't a selection. On leaving the field, an exact name match
  // counts as picking that school; anything else snaps back to the selection.
  input.addEventListener('blur', syncTyped)

  function syncTyped() {
    if (inflight) return
    const typed = input.value.trim()
    const untouched = typed === (selected?.name || '')
    catchUp()
    if (untouched) return
    const exact = typed && schools.find(s => s.normalized === normalizeName(typed))
    if (exact) {
      manual = true
      setSelected({ id: exact.id, name: exact.name })
    } else {
      paint()
      if (!manual && lastTeamName) suggestFrom(lastTeamName)
    }
  }

  function setNote(text, kind) {
    note.textContent = text || ''
    note.className = `adv-school-note${kind ? ` adv-school-note-${kind}` : ''}`
  }

  function paint(clearNote = true) {
    input.value = selected ? selected.name : ''
    if (selected && selected.pending) setNote('Awaiting approval before it shows on leaderboards.', 'pending')
    else if (clearNote) setNote('')
  }

  function setSelected(next) {
    const changed = (next?.id || null) !== (selected?.id || null)
    selected = next
    paint()
    if (changed && onChange) onChange(getValue())
  }

  function getValue() {
    return {
      schoolId: selected ? selected.id : null,
      schoolName: selected ? selected.name : '',
      // The colors the school has on leaderboards, for a new team to start from.
      colors: selected ? getTeamColors(schools.find(s => s.id === selected.id) || selected) : null,
    }
  }

  function suggestFrom(teamName) {
    lastTeamName = teamName
    const res = suggestSchool(teamName, schools)
    candidates = res.candidates
    // Someone is typing a school: theirs wins (syncTyped comes back here if not).
    const typing = document.activeElement === input && input.value.trim() !== (selected?.name || '')
    if (manual || inflight || typing) return
    setSelected(res.match ? { id: res.match.id, name: res.match.name } : null)
  }

  let loaded = false
  let refreshTurn = 0
  async function refresh() {
    const turn = ++refreshTurn
    try {
      const fresh = await listApprovedSchools()
      if (turn !== refreshTurn) return // a newer load is on its way
      schools = fresh.sort((a, b) => a.name.localeCompare(b.name))
      listRead = true
    } catch (err) {
      console.error('school list failed', err)
    }
    // A team name typed before the first load got suggestions against an
    // empty list; run it again now that there's something to match.
    if (!loaded) {
      loaded = true
      if (lastTeamName) suggestFrom(lastTeamName)
    }
    if (document.activeElement !== input) catchUp()
    combo.refresh()
  }

  /**
   * The picked school may have been approved, renamed, merged, or deleted since.
   * One that's gone goes back to the best match for the team name, or None.
   */
  function catchUp() {
    if (!selected || inflight || !listRead) return
    const now = schools.find(s => s.id === selected.id)
    if (now) {
      if (selected.pending || now.name !== selected.name) setSelected({ id: now.id, name: now.name })
    } else if (!selected.pending) {
      manual = false
      setSelected(null)
      if (lastTeamName) suggestFrom(lastTeamName)
    }
  }

  refresh()

  return {
    el,
    getValue,
    setValue(school, isManual = true) {
      manual = isManual
      setSelected(school
        ? { id: school.id, name: school.pending ? UNAPPROVED_LABEL : school.name, pending: !!school.pending }
        : null)
    },
    suggestFrom,
    async commit() {
      if (inflight) await inflight
      syncTyped()
    },
    reset() {
      manual = false
      candidates = []
      lastTeamName = ''
      setSelected(null)
    },
    refresh,
    focus: combo.focus,
  }
}
