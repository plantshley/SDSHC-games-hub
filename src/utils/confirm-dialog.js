/**
 * Styled yes/no dialog. Shares the color popover's overlay and card
 * (leaderboard.css). Mounts on <body> with the app's mode and theme copied
 * over, because the advanced-mode CSS variables are scoped to #app.
 *
 * Open it from a `click` handler, not onTap: a touchscreen's trailing click
 * could otherwise land on the backdrop and close it right away.
 */

import { escapeHtml } from './player-identity.js'

const MAX_LISTED = 8

/**
 * @param {Object} opts
 * @param {string} opts.title
 * @param {string} [opts.body]
 * @param {string[]} [opts.items] - names to list; past eight, the rest are counted
 * @param {string} opts.confirmLabel
 * @param {boolean} [opts.danger] - style the confirm button as destructive
 * @returns {Promise<boolean>}
 */
export function confirmDialog({ title, body = '', items = [], confirmLabel, danger = true }) {
  return new Promise(resolve => {
    const overlay = document.createElement('div')
    overlay.className = 'adv-color-overlay'
    const app = document.getElementById('app')
    if (app) {
      overlay.dataset.mode = app.dataset.mode || 'advanced'
      if (app.dataset.theme) overlay.dataset.theme = app.dataset.theme
    }
    const extra = items.length - MAX_LISTED
    overlay.innerHTML = `
      <div class="adv-color-card adv-confirm-card" role="alertdialog" aria-modal="true" aria-label="${escapeHtml(title)}">
        <h4 class="adv-color-card-title">${escapeHtml(title)}</h4>
        ${items.length ? `
          <ul class="adv-confirm-items">
            ${items.slice(0, MAX_LISTED).map(i => `<li>${escapeHtml(i)}</li>`).join('')}
            ${extra > 0 ? `<li>and ${extra} more</li>` : ''}
          </ul>` : ''}
        ${body ? `<p class="adv-confirm-body">${escapeHtml(body)}</p>` : ''}
        <div class="adv-color-actions">
          <button type="button" class="adv-admin-btn" data-act="cancel">Cancel</button>
          <button type="button" class="adv-admin-btn ${danger ? 'adv-confirm-danger' : 'adv-admin-btn-primary'}" data-act="confirm">${escapeHtml(confirmLabel)}</button>
        </div>
      </div>
    `
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('hashchange', cancel)
      overlay.classList.remove('adv-color-show')
      setTimeout(() => overlay.remove(), 200)
      resolve(value)
    }
    const cancel = () => finish(false)
    // Captured on window, so Escape closes this and not a modal underneath.
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      cancel()
    }
    overlay.querySelector('[data-act="cancel"]').addEventListener('click', cancel)
    overlay.querySelector('[data-act="confirm"]').addEventListener('click', () => finish(true))
    overlay.addEventListener('click', (e) => { if (e.target === overlay) cancel() })
    window.addEventListener('keydown', onKey, true)
    // An idle reset or browser Back while it is open counts as Cancel.
    window.addEventListener('hashchange', cancel)
    document.body.appendChild(overlay)
    requestAnimationFrame(() => overlay.classList.add('adv-color-show'))
    overlay.querySelector('[data-act="cancel"]').focus()
  })
}
