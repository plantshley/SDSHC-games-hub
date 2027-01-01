/**
 * Spots random guessing in games where a wrong answer costs nothing (Field
 * Guide, Jeopardy). The first streak shows a warning. A second one drops that
 * player's score to 0, in the game and on the leaderboard, for the rest of the
 * run (the games zero it in updateScores). Each player has their own history,
 * so turns in between don't break a streak.
 *
 * Only answers that are both fast and wrong count: a slow wrong answer is
 * someone trying, and a fast right one is someone who knows it. Players with no
 * team or school are never checked, since their scores reach no leaderboard.
 */

import { onTap } from './tap.js'
import { escapeHtml } from './player-identity.js'

// This many fast, wrong answers among a player's last WINDOW is a streak.
// Simulated over 30 questions: random tapping is caught over 99% of the time,
// and someone fast and wrong on 1 in 5 is kept off under 1% of the time.
const LIMIT = 4
const WINDOW = 5

/**
 * @param {Object} opts
 * @param {number} opts.fastMs - quicker than this is too fast to have read it
 * @param {HTMLElement} opts.screen - the game screen, which hosts the notice
 * @param {Array} opts.players - the run's live player list
 * @param {Object} opts.runScores - from createRunScores
 */
export function createGuessGuard({ fastMs, screen, players, runScores }) {
  const history = players.map(() => [])
  const warned = new Set()
  let shownAt = 0
  let pending = null

  return {
    /** Call when a question appears. */
    questionShown() {
      shownAt = performance.now()
    },

    /** Call on each answer. A block takes effect at once; `notice` explains it. */
    answered(index, isCorrect) {
      if (!runScores.countsForLeaderboard(index) || runScores.isBlocked(index)) return
      const recent = history[index]
      recent.push(!isCorrect && performance.now() - shownAt < fastMs)
      if (recent.length > WINDOW) recent.shift()
      if (recent.filter(Boolean).length < LIMIT) return
      recent.length = 0
      const blocked = warned.has(index)
      warned.add(index)
      if (blocked) runScores.block(index)
      pending = { index, blocked }
    },

    /** Show the waiting notice, if there is one, then carry on. */
    notice(onDone) {
      if (!pending) { onDone(); return }
      const { index, blocked } = pending
      pending = null
      showNotice(screen, players.length > 1 ? players[index].name : '', blocked, onDone)
    },

    /** Drop a waiting notice: the game is over. */
    stop() {
      pending = null
    },
  }
}

/** Results-screen note under the name of a player whose score wasn't saved. */
export function notSavedHtml(runScores, index) {
  return runScores.isBlocked(index) ? '<span class="adv-guess-note">Score not saved</span>' : ''
}

function showNotice(screen, name, blocked, onDone) {
  const popup = document.createElement('div')
  popup.className = 'adv-sw-completion-overlay'
  popup.innerHTML = `
    <div class="adv-sw-completion-content adv-guess-notice" role="alertdialog" aria-modal="true">
      <h2 class="adv-sw-completion-heading">${blocked ? 'Score Not Saved' : 'Are You Guessing?'}</h2>
      ${name ? `<p class="adv-guess-name">${escapeHtml(name)}</p>` : ''}
      <p class="adv-sw-completion-detail">${blocked
        ? 'Too many answers looked like random guesses, so your score is 0 for the rest of this game. You can keep playing, or start a new game to try again.'
        : 'It looks like you might be answering with random guesses. Take your time and read each question. If this keeps up, your score will drop to 0.'}</p>
      <div class="adv-sw-completion-btns">
        <button class="adv-sw-comp-btn adv-sw-comp-primary">Keep Playing</button>
      </div>
    </div>
  `
  screen.appendChild(popup)
  requestAnimationFrame(() => popup.classList.add('adv-sw-popup-show'))
  let closed = false
  onTap(popup.querySelector('button'), () => {
    if (closed) return
    closed = true
    popup.classList.remove('adv-sw-popup-show')
    setTimeout(() => { popup.remove(); onDone() }, 300)
  })
}
