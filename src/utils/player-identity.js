/**
 * How a player looks in the advanced games: dot, fill color, and the
 * "Team · School" line under their name.
 *
 * Team play gives players their team's two accent colors (team-input.js calls
 * assignPlayerColors as teams resolve). Players with no team keep the color
 * the game gave them.
 */

import { normalizeName, LABEL_SEP } from './leaderboard-shared.js'

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Set or clear a player's team identity. `team` needs `teamName`, and may have
 * `schoolName` (approved schools only, see joinRoster), `color1`, `color2`.
 */
export function setPlayerTeam(player, team) {
  if (!team) {
    player.teamLabel = ''
    player.teamSchool = ''
    player.teamLine = ''
    player.teamColors = null
    return
  }
  // A school playing under its own name reads "Brookings", not twice.
  const school = normalizeName(team.schoolName) === normalizeName(team.teamName) ? '' : team.schoolName
  player.teamLabel = team.teamName
  player.teamSchool = school || ''
  player.teamLine = school ? `${team.teamName}${LABEL_SEP}${school}` : team.teamName
  player.teamColors = team.color1 && team.color2 ? [team.color1, team.color2] : null
}

/**
 * Name every player. A typed name (`typedName`) always wins. Without one, a
 * player on a team goes by the team's name, numbered when teammates also left
 * theirs blank, with only the school underneath. Everyone else is "Player N".
 */
export function assignPlayerNames(players) {
  const typed = (p) => (p.typedName || '').trim()
  const goesByTeam = (p) => !typed(p) && p.teamId && p.teamLabel
  const sharing = new Map()
  for (const p of players) if (goesByTeam(p)) sharing.set(p.teamId, (sharing.get(p.teamId) || 0) + 1)
  const seen = new Map()
  players.forEach((p, i) => {
    if (goesByTeam(p)) {
      const n = (seen.get(p.teamId) || 0) + 1
      seen.set(p.teamId, n)
      p.name = sharing.get(p.teamId) > 1 ? `${p.teamLabel} ${n}` : p.teamLabel
      p.teamLine = p.teamSchool
      return
    }
    p.name = typed(p) || `Player ${i + 1}`
    p.teamLine = [p.teamLabel, p.teamSchool].filter(Boolean).join(LABEL_SEP)
  })
}

/**
 * Give every player their dot colors. Up to four players can share a team, so
 * its two colors are arranged differently for each: split, split the other
 * way, all primary, all secondary.
 */
export function assignPlayerColors(players) {
  const seen = new Map()
  for (const p of players) {
    if (!p.baseColor) p.baseColor = p.color
    if (!p.teamColors) {
      p.color = p.baseColor
      p.color2 = null
      continue
    }
    const [a, b] = p.teamColors
    const n = seen.get(p.teamId) || 0
    seen.set(p.teamId, n + 1)
    ;[p.color, p.color2] = [[a, b], [b, a], [a, a], [b, b]][n % 4]
  }
}

/**
 * CSS for a team's dot, the same everywhere: a flat circle, half and half. Only
 * black and white get an outline, each in the theme where it would vanish (the
 * ring colors in theme.css are transparent in the other).
 */
export function teamDotStyle(color1, color2) {
  const bg = color2 && color2 !== color1
    ? `linear-gradient(90deg, ${color1} 50%, ${color2} 50%)`
    : color1
  const colors = [color1, color2].filter(Boolean)
  const rings = []
  if (colors.some(isBlack)) rings.push('0 0 0 1px var(--adv-dot-ring-black)')
  if (colors.some(isWhite)) rings.push('0 0 0 1px var(--adv-dot-ring-white)')
  return `background: ${bg};${rings.length ? ` box-shadow: ${rings.join(', ')};` : ''}`
}

export function playerDotStyle(p) {
  return teamDotStyle(p.color, p.color2)
}

export function paintPlayerDot(el, p) {
  if (el) el.style.cssText = playerDotStyle(p)
}

/** The muted "Team · School" line, or '' for a player with no team. */
export function teamLineHtml(p) {
  return p.teamLine
    ? `<span class="adv-player-team" title="${escapeHtml(p.teamLine)}">${escapeHtml(p.teamLine)}</span>`
    : ''
}

/** The single-player score in a game's side panel: who is playing, then their score. */
export function soloScoreHtml(p, scoreId) {
  return `
    <span class="adv-sw-sidebar-heading">Score</span>
    <div class="adv-sw-solo-score">
      <span class="adv-sw-player-dot" style="${playerDotStyle(p)}"></span>
      <span class="adv-sw-player-name">${escapeHtml(p.name)}${teamLineHtml(p)}</span>
      <span class="adv-sw-solo-value" id="${scoreId}">0</span>
    </div>
  `
}

/** Turn popup content: dot, message, and the player's team under it. */
export function turnPopupHtml(p, text) {
  return `
    <div class="adv-sw-turn-content">
      <span class="adv-sw-turn-popup-dot" style="${playerDotStyle(p)}"></span>
      <span class="adv-turn-popup-text">${escapeHtml(text || `${p.name}'s Turn`)}${teamLineHtml(p)}</span>
    </div>
  `
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

// The cutoffs keep the brightest yellow (0.90) from counting as white.
const isBlack = (hex) => luminance(hex) < 0.03
const isWhite = (hex) => luminance(hex) > 0.95

/**
 * The player's color for bars and borders. A team can be black or white, which
 * vanishes against the dark or light theme, so this falls back to the team's
 * other color, then to gray.
 */
export function playerFillColor(p) {
  const light = document.getElementById('app')?.dataset.theme === 'light'
  const visible = (hex) => (light ? !isWhite(hex) : !isBlack(hex))
  return [p.color, ...(p.teamColors || [])].find(visible) || '#787878'
}
