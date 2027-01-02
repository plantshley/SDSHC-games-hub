/**
 * Team accent colors — shared palette, deterministic fallback, and a swatch
 * picker component.
 *
 * Every team carries two accent colors used across the leaderboard. They're
 * set two ways:
 *   - Manually, via the swatch picker on the roster screen / admin panel.
 *   - Automatically, when a team is created by a player just typing a new name
 *     on a game intro. `deriveTeamColors()` produces a stable pair from the
 *     team's id so the same team always looks the same without anyone picking.
 *
 * `getTeamColors()` is the read-side accessor: stored colors if present, else
 * the deterministic fallback. This keeps legacy teams (created before colors
 * existed) looking consistent with no data migration.
 */

import { onTap } from './tap.js'

export const TEAM_PALETTE = [
  '#38cebc', // teal
  '#b8e84a', // yellow-green
  '#ff71ce', // pink
  '#01cdfe', // cyan
  '#b967ff', // purple
  '#ffe627', // amber
  '#ff4b57', // coral
  '#6bd968', // green
  '#4d96ff', // blue
  '#ff9f43', // orange
  '#ffffff', // white (outlined in light mode, see leaderboard.css)
  '#141414', // black
  '#787878', // grey
  '#835915', // brown

]

// Palette values that were later changed, mapped to their replacement so teams
// saved with the old value still match a swatch.
const RETIRED_COLORS = { '#eaeaea': '#ffffff' }

function currentColor(c) {
  return RETIRED_COLORS[String(c).toLowerCase()] || c
}

// Team and school docs can be created without signing in, and colors are written
// into style attributes, so anything that isn't a plain hex color is ignored.
const isHex = (c) => /^#[0-9a-f]{6}$/i.test(c)

function hashString(s) {
  let h = 0
  for (let i = 0; i < String(s).length; i++) {
    h = (h * 31 + String(s).charCodeAt(i)) | 0
  }
  return Math.abs(h)
}

/**
 * Deterministic two-distinct-color pair from a seed (team id or name).
 * @param {string} seed
 * @returns {{ color1: string, color2: string }}
 */
export function deriveTeamColors(seed) {
  const h = hashString(seed || '')
  const i = h % TEAM_PALETTE.length
  let j = (Math.floor(h / TEAM_PALETTE.length) + 1) % TEAM_PALETTE.length
  if (j === i) j = (i + 1) % TEAM_PALETTE.length
  return { color1: TEAM_PALETTE[i], color2: TEAM_PALETTE[j] }
}

/**
 * Stored colors if the team has them, else the deterministic fallback.
 * @param {{ id?: string, name?: string, color1?: string, color2?: string }} team
 * @returns {{ color1: string, color2: string }}
 */
export function getTeamColors(team) {
  if (team && isHex(team.color1) && isHex(team.color2)) {
    return { color1: currentColor(team.color1), color2: currentColor(team.color2) }
  }
  return deriveTeamColors(team ? team.id || team.name : '')
}

const samePair = (a, b) => a.color1 === b.color1 && a.color2 === b.color2

/**
 * The colors a saved team takes on when its school is set: the school's, unless
 * someone picked the team's colors by hand (`colorsPicked`). Teams saved before
 * that field existed change only when their colors are clearly automatic: the
 * fallback pair, or the colors of the school they were at.
 * @returns {{ color1: string, color2: string } | {}} fields to save on the team
 */
export function schoolColorsPatch(team, school, previousSchool) {
  if (!school || team.colorsPicked) return {}
  const own = getTeamColors(team)
  const automatic = team.colorsPicked === false
    || samePair(own, deriveTeamColors(team.id))
    || (!!previousSchool && samePair(own, getTeamColors(previousSchool)))
  return automatic ? getTeamColors(school) : {}
}

/**
 * Inline two-row swatch picker (Primary + Secondary). Returns the element plus
 * a `getValue()` reader. Optional `onChange(colors)` fires on every selection.
 *
 * @param {{ color1: string, color2: string }} initial
 * @param {(colors: { color1: string, color2: string }) => void} [onChange]
 * @returns {{ el: HTMLElement, getValue: () => { color1: string, color2: string }, focus: () => void }}
 */
export function createColorSwatchPicker(initial, onChange) {
  const state = {
    color1: initial?.color1 || TEAM_PALETTE[0],
    color2: initial?.color2 || TEAM_PALETTE[1],
  }

  const el = document.createElement('div')
  el.className = 'adv-color-picker'
  el.innerHTML = `
    <div class="adv-color-rows">
      <div class="adv-color-row" data-slot="color1">
        <span class="adv-color-label">Primary</span>
        <div class="adv-color-swatches">
          ${TEAM_PALETTE.map(c => `<button type="button" class="adv-color-swatch" data-color="${c}" style="background:${c}" aria-label="${c}"></button>`).join('')}
        </div>
      </div>
      <div class="adv-color-row" data-slot="color2">
        <span class="adv-color-label">Secondary</span>
        <div class="adv-color-swatches">
          ${TEAM_PALETTE.map(c => `<button type="button" class="adv-color-swatch" data-color="${c}" style="background:${c}" aria-label="${c}"></button>`).join('')}
        </div>
      </div>
    </div>
    <div class="adv-color-preview">
      <span class="adv-color-preview-chip"></span>
      <span class="adv-color-preview-text">Preview</span>
    </div>
  `

  function refresh() {
    el.querySelectorAll('.adv-color-row').forEach(row => {
      const slot = row.dataset.slot
      row.querySelectorAll('.adv-color-swatch').forEach(sw => {
        sw.classList.toggle('adv-color-swatch-active', sw.dataset.color === state[slot])
      })
    })
    const chip = el.querySelector('.adv-color-preview-chip')
    chip.style.background = `linear-gradient(135deg, ${state.color1}, ${state.color2})`
  }

  const rows = [...el.querySelectorAll('.adv-color-row')].map(r => [...r.querySelectorAll('.adv-color-swatch')])
  rows.forEach((swatches, r) => {
    const slot = r === 0 ? 'color1' : 'color2'
    swatches.forEach((sw, i) => {
      const pick = (e) => {
        e.preventDefault()
        e.stopPropagation()
        state[slot] = sw.dataset.color
        refresh()
        if (onChange) onChange({ ...state })
      }
      onTap(sw, pick)
      // Keyboard: arrows move, Enter or Space picks.
      sw.addEventListener('keydown', (e) => {
        const to = {
          ArrowLeft: swatches[i - 1], ArrowRight: swatches[i + 1],
          ArrowUp: rows[r - 1]?.[i], ArrowDown: rows[r + 1]?.[i],
        }[e.key]
        if (to) {
          e.preventDefault()
          to.focus()
        } else if (e.key === 'Enter' || e.key === ' ') {
          if (e.repeat || state[slot] === sw.dataset.color) e.preventDefault()
          else pick(e)
        }
      })
    })
  })

  refresh()

  return {
    el,
    getValue: () => ({ ...state }),
    focus: () => (el.querySelector('.adv-color-swatch-active') || rows[0][0]).focus(),
  }
}

/**
 * Modal popover wrapping the swatch picker with Save / Cancel. Used by the
 * admin panel where an always-visible picker per row would be too dense.
 *
 * @param {{ color1: string, color2: string }} initial
 * @param {(colors: { color1: string, color2: string }) => void} onSave
 * @param {{ title?: string }} [opts]
 */
export function openColorPopover(initial, onSave, { title = 'Team colors' } = {}) {
  const existing = document.querySelector('.adv-color-overlay')
  if (existing) existing.remove()

  const overlay = document.createElement('div')
  overlay.className = 'adv-color-overlay'
  const app = document.getElementById('app')
  if (app) {
    overlay.dataset.mode = app.dataset.mode || 'advanced'
    if (app.dataset.theme) overlay.dataset.theme = app.dataset.theme
  }

  const card = document.createElement('div')
  card.className = 'adv-color-card'
  const heading = document.createElement('h4')
  heading.className = 'adv-color-card-title'
  heading.textContent = title
  card.appendChild(heading)

  const picker = createColorSwatchPicker(initial)
  card.appendChild(picker.el)

  const actions = document.createElement('div')
  actions.className = 'adv-color-actions'
  actions.innerHTML = `
    <button type="button" class="adv-admin-btn" data-act="cancel">Cancel</button>
    <button type="button" class="adv-admin-btn adv-admin-btn-primary" data-act="save">Save</button>
  `
  card.appendChild(actions)
  overlay.appendChild(card)
  document.body.appendChild(overlay)
  requestAnimationFrame(() => overlay.classList.add('adv-color-show'))

  // Captured on window, so Escape closes this and not a modal underneath.
  const onKey = (e) => {
    if (!overlay.isConnected) {
      window.removeEventListener('keydown', onKey, true)
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      close()
    }
  }
  window.addEventListener('keydown', onKey, true)

  const close = () => {
    window.removeEventListener('keydown', onKey, true)
    overlay.classList.remove('adv-color-show')
    setTimeout(() => overlay.remove(), 200)
  }

  onTap(overlay, (e) => {
    if (e.target === overlay) close()
  })
  onTap(actions.querySelector('[data-act="cancel"]'), (e) => {
    e.stopPropagation()
    close()
  })
  onTap(actions.querySelector('[data-act="save"]'), (e) => {
    e.stopPropagation()
    onSave(picker.getValue())
    close()
  })
}
