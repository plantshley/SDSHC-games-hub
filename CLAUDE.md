# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Educational game hub for South Dakota Soil Health Coalition (SDSHC) events. Runs on a 23.8" Dell OptiPlex 7410 touchscreen (1920x1080). Fully offline capable, deployed via GitHub Pages.

**Dual-mode architecture:**
- **Kid Mode** — pixel-art game hub for Pre-K through Middle School. Content sourced from 4 Youth Activities PDFs.
- **Advanced Mode** — sleek, modern game hub for high school and college students. Content sourced from USDA "Full Set Soil Health Lesson Plans" PDF + upgraded kid content + credible web sources (USDA, NRCS, peer-reviewed journals).

## Constraints

- **No sound** — silent operation only
- **No external API calls for gameplay** — everything game-related runs offline. Sole exception: Google Analytics 4 telemetry (fire-and-forget, fails silently when blocked/offline; see [src/utils/analytics.js](src/utils/analytics.js), measurement ID `G-P08D60FD2Y`).
- **All assets local** — fonts bundled, no CDN
- **Touch-first** — no hover-only interactions, all targets minimum 44px. Glow/hover effects must also trigger on tap.
- **Design size** — layouts are tuned at **1536×738 CSS px** (a 1920×1080 laptop at 125% Windows scaling, browser window with toolbars) and must not scroll or overflow at that size. The kiosk runs Windows at 125%, so it is 1536×864. Bigger viewports (e.g. a 1920 monitor at 100%) are zoomed up to the design size by [app-zoom.js](src/utils/app-zoom.js); smaller ones use responsive overrides. See the Responsive Layout section.
- **Kid Mode auto-reset** — 120s idle returns to intro screen, 10s warning at 110s
- **Advanced Mode auto-reset** — 600s (10 min) idle returns to intro screen
- **Admin panel disables idle timer** — `#advanced/admin` keeps the timer off so an admin typing/picking colors isn't kicked back to intro mid-task
- **Progress resets on idle timeout** — each kiosk user starts fresh. Idle reset clears `sdshc-progress` and the session-scoped Farm World look (`sdshc-fw-look`); all `sdshc-lb-*` leaderboard keys survive.

## Tech Stack

- **Vite** — dev server and bundler (`npm run dev` / `npm run build`)
- **Vanilla JavaScript** — ES modules, no framework
- **CSS** — custom properties for theming, no preprocessor
- **three.js** — used ONLY by the Farm World explorer (lazy-loaded chunk, bundled locally — still no CDN/offline-safe)

## Screen Flow

```
Intro Screen (mode select)
  ├── Kid Mode → Grade Select → Game Select → Game → back to Game Select
  └── Advanced Mode → Game Select → Game → back to Game Select
```

## Route Patterns

Hash-based SPA router with mode-aware prefixes:
```
#intro                          → Intro / mode select (default)
#kid/splash                     → Kid splash screen
#kid/grade-select               → Kid tier selection
#kid/game-select/{tier}         → Kid game grid per tier
#kid/game/{gameId}/{level}      → Kid in-game
#advanced/game-select           → Advanced game grid
#advanced/game/{gameId}/{level} → Advanced in-game
#advanced/play-mode             → Team-vs-casual prompt (on each fresh entry, event or not)
#advanced/roster                → Event roster setup (team-play only; redirects to game-select otherwise)
#advanced/admin                 → Leaderboard admin panel (idle timer off)
```

`navigate(path)` auto-prepends current mode. Use `navigateRaw(hash)` for cross-mode navigation (intro, idle reset). Legacy unprefixed hashes are treated as kid mode for backwards compat.

`switchScreen()` in [main.js](src/main.js) defensively sweeps orphaned `.screen` elements before each transition so interrupted animations can't leave stacked DOM. Game/screen modules don't need to replicate this.

## File Structure

```
public/
  assets/
    sprites/        # pixel-art PNGs (Sprout Lands pack) — Kid Mode only
    svg/            # SVG diagrams and game assets — Kid Mode only
    gifs/           # animated GIFs (farm scenes, animals, plants) — Kid Mode only
    backgrounds/    # pixel-background*.jpg — Kid Mode only
    field-guide/    # *.webp photos for Field Guide (Advanced) — only image assets in Advanced Mode
    fonts/          # Silkscreen, 04b03, JetBrains Mono, Noto Sans Symbols 2 (plus ℵ and ⧉ cut from Noto Sans Math)
    other/          # misc PNGs used by a few kid games
src/
  main.js           # entry point, mode-aware route handling, screen-sweep on transitions
  router.js         # hash-based SPA router with mode prefixes
  idle-timer.js     # idle detection with configurable timeout per mode
  styles/
    base.css        # reset, @font-face, CSS custom properties
    hub.css         # kid mode: splash, grade select, game select
    games.css       # kid mode: shared in-game UI components
    transitions.css # screen transition animations (shared)
    intro.css       # intro screen: gradient spheres, particles, glow effects
    theme.css       # advanced mode: dark/light CSS custom properties
    advanced.css    # advanced mode: all advanced UI styles
    leaderboard.css # leaderboard modal, play-mode, roster, admin panel
  screens/
    intro.js        # mode select screen (Kid Mode / Advanced Mode)
    splash.js       # kid mode: title screen
    grade-select.js # kid mode: character + tier selection
    game-select.js  # kid mode: game card grid per tier
    advanced-game-select.js  # advanced mode: game card grid
    advanced-play-mode.js    # advanced mode: team-vs-casual prompt (sessionStorage choice)
    advanced-roster.js       # advanced mode: event roster setup (team play only)
    advanced-admin.js        # advanced mode: leaderboard admin panel (Phase 1A: no auth)
  games/
    soil-cake.js    # Kid game modules (standalone, export createXxxGame())
    coloring.js
    planting-sim.js
    spin-wheel.js
    trivia-blitz.js
    advanced/
      spin-wheel.js       # Advanced: converted from kid, dark theme, multiplayer
      trivia-blitz.js     # Advanced: converted from kid, dark theme, multiplayer
      jeopardy.js         # Advanced: category grid, daily doubles, multiplayer
      word-game.js        # Advanced: Wheel of Fortune style, multiplayer
      field-guide.js      # Advanced: photo ID game (exception to no-image rule)
      connections.js      # Advanced: NYT Connections style, group 16 tiles
      farm-world/         # Advanced: 3D farm explorer (three.js) — index.js, world.js, controls.js
  data/
    game-registry.js      # kid mode game metadata (GAMES array + TIER_META)
    advanced-game-registry.js  # advanced mode game metadata (flat ADVANCED_GAMES array + getGamePar())
    content/
      soil-cake.js        # kid content files
      coloring.js
      planting-sim.js
      spin-wheel.js
      trivia-blitz.js
      advanced/
        shared.js         # PLAYER_COLORS palette shared across advanced games
        spin-wheel.js     # advanced content: PDF + upgraded kid categories
        trivia-blitz.js
        jeopardy.js
        word-game.js
        field-guide.js
        connections.js
  utils/
    svg-recolor.js       # SVG preprocessing for coloring game
    gradient-bg.js       # animated gradient background for advanced games
    theme-toggle.js      # dark/light mode toggle component
    help-overlay.js      # help/rules overlay component
    typewriter.js        # typewriter text animation effect
    game-helpers.js      # shuffleArray + transitionTo, shared by advanced games
    analytics.js         # GA4 wrapper (trackEvent + named helpers); fails silently
    narrow-gate.js       # CSS-driven "screen too narrow" overlay mounted by game screens
    app-zoom.js          # zooms <body> on viewports bigger than the 1536×738 design size; toCss/cssRect helpers
    leaderboard-api.js   # leaderboard data layer (Promise-returning; localStorage today, Firestore-ready)
    leaderboard-modal.js # createLeaderboardButton() trophy + modal with tabs
    team-input.js        # shared player+team input rows for advanced game intros
    confirm-dialog.js    # styled yes/no dialog (confirmDialog), used for every confirmation on the site (never window.confirm)
    live-data.js         # watchWhileShown(): re-run a screen's loaders when teams/schools/events/scores change on any device
    player-identity.js   # player dots in team colors, "Team · School" lines, turn popup markup, escapeHtml
    team-colors.js       # team accent palette, deterministic fallback, swatch picker
    profanity.js         # isClean(name) wordlist filter for team-name submissions
    leaderboard-shared.js # pure logic both backends share: team identity, roster join, aggregation
    combobox.js          # styled dropdown wrapped around a text input (replaces native <datalist>)
    guess-guard.js       # random-guessing warning, then score block (Field Guide, Jeopardy)
    school-picker.js     # combobox + None/Add-new-school/fuzzy auto-pick, for roster + admin modal
    school-match.js      # pure fuzzy school suggestion (suggestSchool) used by the picker
```

## Fonts

Four bundled fonts. Never use Google Fonts CDN.

| Font | CSS Variable | Usage |
|------|-------------|-------|
| Silkscreen | `--font-title` | Main titles, hub name (both modes) |
| 04b03 | `--font-header` | Section headers, game titles (Kid Mode only) |
| JetBrains Mono | `--font-body` | Body text, questions (both modes) |
| Noto Sans Symbols 2 | (no var — used directly) | Unicode game icons in the advanced game registry. Both files have their descent cut to 340 so icons sit level with text; do the same to a replacement |

## Intro Screen

The entry point for the hub. Choosing a mode navigates into that mode's flow.

- **Background:** Animated gradient spheres (teal/green palette), grid overlay, noise texture, ambient floating particles, touch-interactive particles
- **Title:** "SDSHC Games Hub" in Silkscreen with teal glow effect
- **Kid Mode button:** Rainbow animated gradient text → navigates to `#kid/grade-select`
- **Advanced Mode button:** Teal→yellow-green gradient text → navigates to `#advanced/game-select`
- Buttons have idle pulse animation and particle burst on tap

## Kid Mode

### Colors

| Tier | Color | Hex |
|------|-------|-----|
| Little Sprouts (Pre-K - 2nd) | Green | `#a6c264` |
| Meadow Makers (3rd - 5th) | Pink | `#e496d7` |
| Harvest Guardians (Middle & High) | Teal | `#38cebc` |

Base palette: earthy greens, warm browns, sky blues, cream/parchment backgrounds. Inspired by Cupnooble's Sprout Lands asset pack.

### Visual Design Rules (Kid Mode)

- **Nature-centered** — fill dead space with foliage sprites and creature GIFs
- **Pixel art aesthetic** — all UI elements consistent with Sprout Lands style
- **Smooth transitions** — CSS transitions (slide/fade, ~300ms)
- **No wooden signboard assets for buttons** — CSS-styled card buttons with tier accent colors
- Uses image assets: sprites, SVGs, GIFs, backgrounds

### Grade Tiers

| Tier | Name | Grades | Games |
|------|------|--------|-------|
| 1 | Little Sprouts | Pre-K - 2nd | Games 1-4 (visual, drag, tap, zero reading) |
| 2 | Meadow Makers | 3rd - 5th | Games 5-8 (matching, trivia, cause-and-effect) |
| 3 | Harvest Guardians | Middle & High | Games 9-11 (systems, strategy, challenging trivia) |

### Kid Games (11 total)

1. Build a Soil Cake — fill soil layers with colors
2. Dot-to-Dot — starfield aesthetic, glowing numbered dots
3. Things That Don't Belong — tap the odd one out (4 items)
4. Soil Critter Coloring — canvas flood-fill on SVG line art
5. Planting Simulation — drag plants to correct garden zones
6. Spin the Soil Wheel — spin wheel + trivia questions
7. Odd One Out — fast-paced classification rounds
8. Drag and Drop Matching — match words to images/positions
9. Farm Manager Simulator — select conservation practices for scenarios
10. Soil Health Trivia Blitz — timed multiple choice
11. Soil Food Web Builder — drag organisms + draw feeding arrows

## Advanced Mode

### Design Rules (Advanced Mode)

- **NO image assets** — everything is CSS-only, Unicode symbols, inline SVG at most **field guide game is exception**
- **Clean, sleek, modern UI** — no pixel art, no sprites, no decorative images
- **Dark/light mode toggle** — dark default, light option. Persisted in `localStorage`
- **Silkscreen** for titles, **JetBrains Mono** for body text
- **All games support multiplayer** — up to 4 players, turn-based
- **End-of-game impact overlays** — brief conservation/soil health takeaway messages where applicable

### Colors (Advanced Mode)

CSS custom properties scoped under `[data-mode="advanced"]`:
```
--adv-bg: #0a0a14           (dark background)
--adv-surface: #1a1a2e      (card/panel surfaces)
--adv-text: #e0e0e0          (primary text)
--adv-accent: #38cebc        (teal — primary accent)
--adv-accent-secondary: #b8e84a  (yellow-green — secondary accent)
--adv-border: #2a2a3e        (subtle borders)
```

Light theme overrides under `[data-mode="advanced"][data-theme="light"]`.

### Advanced Games (6 total)

1. **Spin the Wheel** (`adv-spin-wheel`) — converted from kid version, harder questions, dark theme, multiplayer
2. **Trivia Blitz** (`adv-trivia-blitz`) — converted from kid version, college-level questions, dark theme, multiplayer
3. **Soil Jeopardy** (`adv-jeopardy`) — category grid (6 categories x 5 point values), daily doubles, multiplayer
4. **Word or Worm?** (`adv-word-game`) — Wheel of Fortune style, guess soil science terms letter by letter, multiplayer
5. **Field Guide** (`adv-field-guide`) — photo identification game (exception to no-image-assets rule), multiplayer
6. **Conservation Connections** (`adv-connections`) — NYT Connections style, sort 16 tiles into 4 hidden groups, multiplayer

### Farm World (hidden 7th experience)

**Farm World** (`adv-farm-world`) — Coastal World-inspired 3D farm explorer ([src/games/advanced/farm-world/](src/games/advanced/farm-world/)). Walk a mascot character around two low-poly procedural islands (three.js — second exception to the no-image-assets rule: WebGL canvas, but zero textures/image files) and visit 12 stations — 7 on a ring around the main island, 5 along a winding trail on a second island reached by a wooden bridge. Each station shows a lesson → 2 multiple-choice questions → sourced fact, then visually restores that corner of the farm. Question pools reuse the Trivia Blitz rounds (all 12 rounds now have a station); facts reuse existing IMPACT_MESSAGES ([src/data/content/advanced/farm-world.js](src/data/content/advanced/farm-world.js)). The in-world HUD is deliberately Coastal-style (white rounded cards, identical in both themes); the Soil Health meter expands on tap into a per-station restore checklist; the world screen `.adv-fw-world` is excluded from the advanced-mode position clamp in advanced.css. Movement is clamped to a union of regions (two island circles + a bridge capsule) in world.js; standable raised surfaces register in `walkables` for the ground-height raycast.

Four **NPCs** (procedural dolls) wander patrol routes across both islands — walk up and press E / tap Talk for short sourced tips. Dialogue is an in-scene speech bubble (no modal blur): the camera zooms to frame the pair, the NPC pauses and faces you, and only the line text floats/fades between lines. Their looks, dialogue lines, and route keys are plain data in [src/data/content/advanced/farm-world-npcs.js](src/data/content/advanced/farm-world-npcs.js); design a look in the in-game customizer and run `fwExportLook()` in the browser console to dump the doll-state JSON for pasting into an NPC's `look`.

- **Not in the game grid** — registry entry has `hidden: true` (filtered out of `getAllAdvancedGames()`, still routable via `getAdvancedGameById`). Launched only from the circular 𖧧 button in the bottom right corner of game select.
- Single player, no leaderboard recording (its `par` is defensive only).
- Controls: on-screen virtual joystick (kiosk) + WASD/arrows (laptops); E/Enter/Space or the Visit button to interact. Drag the scene to orbit the camera, wheel/two-finger-pinch to zoom, ⊙ topbar button resets the view. ✦ toggles between the two playable explorers — the "doll" ported from fairy-worlds (default; [procedural-character.js](src/games/advanced/farm-world/procedural-character.js)) and the farmer mascot. ☺ opens the player customizer, which follows the active character: farmer rows (body/hat/shoes/backpack swatches) or the doll's schema-driven rows (native color pickers, hair/shirt/bottom/wings variants, 14 accessories with per-accessory colors). The whole look (incl. active character + doll state) persists in sessionStorage `sdshc-fw-look`. The theme-toggle slot in the world topbar is a day/night switch for the 3D scene (default day) — the app theme toggle only appears on the Farm World intro.
- Standard narrow gate at ≤ 599px; falls back to a friendly message if WebGL is unavailable.

### Advanced Game Registry

Flat array (no tiers). Each entry:
```js
{ id, title, description, icon (Unicode symbol, swappable later), players, par, hidden?, module: () => import(...) }
```

`par` is the leaderboard's normalization reference — see the Leaderboard section below. To recalibrate after watching real play, just edit the number; the entire score history re-normalizes instantly. `getGamePar(id)` from the same module is the read-side accessor (falls back to `DEFAULT_PAR = 1500` for unknown ids).

### Content Strategy (Advanced Mode)

**Sources (priority order):**
1. USDA "Full Set Soil Health Lesson Plans" PDF (18 lessons, 113 pages)
2. Existing kid content upgraded with harder vocabulary and trickier answer choices
3. Credible web sources: USDA website, NRCS, peer-reviewed research journals

**Topics from USDA PDF:** Soil Components, Texture & Structure, Organic Matter, Textural Triangle, Soil Moisture, Erosion, Bulk Density, Soil Respiration, EC, pH, Nitrogen Cycle, Phosphorus, Infiltration

**Topics upgraded from kid content:** Soil Art & Culture (history/culture focus), Indigenous Farming (practices, history, regions), Agronomy Careers (types, goals), Conservation Practices (practice types, uses, relationships to soil/farming/climate/wildlife), Climate Change, Carbon Cycle

**Rules:**
- NO calculation-style questions — all conceptual
- Do not invent educational facts — all content sourced from PDF, kid content, or credible web sources
- End-of-game impact overlays: 1-2 sentence conservation impact messages, auto-dismiss after ~8s, only where topically natural

## Game Module Pattern

Each game is a standalone module exporting a `createXxxGame()` function that returns a DOM element. No GameBase class — games manage their own state, DOM, and events.

Games register via their respective registry (`game-registry.js` for kid, `advanced-game-registry.js` for advanced). Advanced games are lazy-loaded via dynamic `import()` in the registry.

Content is separated into data files in `src/data/content/` (kid) and `src/data/content/advanced/` (advanced).

### Advanced Game Shared Utils

Advanced games share common UI components from `src/utils/`:
- `gradient-bg.js` — `addGradientBackground(el)` adds the animated gradient spheres backdrop
- `theme-toggle.js` — `createThemeToggle()` returns a dark/light toggle button, persists to `localStorage`
- `help-overlay.js` — `createHelpButton(rules)` returns a "?" button that shows a rules overlay
- `typewriter.js` — `typewriter(el, text)` animates text character by character
- `game-helpers.js` — `shuffleArray(arr)` and `transitionTo(currentEl, newEl)` used by every advanced game
- `leaderboard-modal.js` — `createLeaderboardButton()` returns the trophy button to drop into the top bar; opens the leaderboard modal
- `team-input.js` — shared player + team-name input rows for game intros, behavior driven by current play mode
- `analytics.js` — `trackGameStart / trackGameComplete / trackGameQuit / trackTopicSelect` etc. Fire-and-forget; safe to call when offline

Every advanced game screen must use `flex-direction: column` layout with `padding-top: 48px` on the main panel to accommodate the top bar.

## Leaderboard (Advanced Mode)

A team/school competition system layered on Advanced Mode. **All phases are live:** Phase 1A (data layer), Phase 1B (Firebase/Firestore backend + Firebase-Auth admin sign-in), and Phase 2 (par-normalized scoring). The backend is selected by `USE_FIRESTORE` in [src/firebase/config.js](src/firebase/config.js) — currently `true` (Firestore + offline persistence). Flip it to `false` to fall back to the localStorage layer. See [the-website-advanced-mode-fluttering-dove plan](../../.claude/plans/the-website-advanced-mode-fluttering-dove.md) for the full design.

### Flow

```
Intro → Advanced Mode
  └── no session play-mode → #advanced/play-mode (event or not)
        ├── Team play (event running)  → #advanced/roster → #advanced/game-select
        ├── Earn points for your school (no event) → #advanced/roster (school chooser) → #advanced/game-select
        └── Casual     → #advanced/game-select  (teamId stays null on scores)
```

Session play-mode lives in `sessionStorage['sdshc-lb-play-mode']`. Returning to `#intro` clears it so each fresh entry re-prompts.

**School play (no event running):** the first play-mode button becomes "Earn Points for Your School" (play mode `school`). The roster route then shows a single chooser of **approved schools only** (no adding, no teams; `createSchoolChoiceScreen` in [advanced-roster.js](src/screens/advanced-roster.js)), saved in `sdshc-lb-session-school`. Game intros show player rows with a "Playing for …" notice, and [score-save-status.js](src/utils/score-save-status.js) tags each teamless entry with that `schoolId`, so the games need no changes. These scores count only on the All-Time (and month) **school** board. A school session ignores events that open later, so a classroom playing on its own never lands in an event it didn't choose.

**Event changes mid-session:** Team Play records which event it joined (`sdshc-lb-play-event`). Each return to game select checks it (`sessionEventEnded` in [main.js](src/main.js)); if that event is no longer open, the session goes back to the play-mode prompt, which joins whatever is running now. An unreadable or cold-cache event list never triggers this.

### Data layer

[src/utils/leaderboard-api.js](src/utils/leaderboard-api.js) is a thin **backend selector**: it re-exports either `leaderboard-api.firestore.js` (when `USE_FIRESTORE`) or `leaderboard-api.local.js`. Both expose the identical Promise-returning surface, so callers never change. Every consumer imports from `leaderboard-api.js`, never the impls directly.

**Firestore mode (live):** collections `/teams`, `/schools`, `/events`, `/scores`, plus `/admins/{uid}` (admin allow-list checked by `firestore.rules`) and `/config`. Offline persistence is `persistentLocalCache` + `persistentSingleTabManager` — **single browser tab only**. Writes made offline cache immediately and replay on reconnect; idempotency is by deterministic score doc ids `{runId}__{i}`.

**Per-kiosk / session keys (used in both modes):**
```
sdshc-lb-active-event  eventId|null (per-kiosk, localStorage)
sdshc-lb-pinned-event  eventId|null (per-kiosk, localStorage: admin "Set kiosk to" pick; holds while that event is open, even with several running; "None (auto)" clears it)
sdshc-lb-kiosk-id      stable UUID (per-kiosk, localStorage)
sdshc-lb-play-mode     "team" | "casual" (sessionStorage, see above)
sdshc-lb-play-event    eventId | "" (sessionStorage: event a Team Play session joined, "" = none)
sdshc-lb-session-school {id, name} (sessionStorage: the school a 'school' session plays for)
```

**localStorage mode only** (`USE_FIRESTORE = false`) additionally stores the full dataset under `sdshc-lb-teams` / `sdshc-lb-schools` / `sdshc-lb-events` / `sdshc-lb-scores` (`{ schemaVersion, … }`). In Firestore mode those are superseded by the collections above.

### Team status model

- **Global team status** (`team.status`): `pending | approved | hidden`. Controls visibility on the All-Time leaderboard.
- **Per-event roster status** (entry in `event.roster`): `pending | approved`. Controls visibility on the Current-Event leaderboard. Independent of global status — an organizer can approve a team for one event without committing to statewide visibility.
- The team **dropdown** on game intros ([combobox.js](src/utils/combobox.js), not a native `<datalist>`) lists the event's **approved roster teams only**, labeled "Name · School". Pending teams are intentionally excluded so unmoderated names don't get suggested. A pending team is still immediately playable: typing its name resolves against the whole roster first (label, then a unique bare name) and tags scores correctly. Scores just don't appear publicly until the team is approved.
- Profane names blocked inline by `isClean()` in [profanity.js](src/utils/profanity.js) before they hit the queue.

### Schools

- **Schools** (`/schools`): `{ name, normalized, status: pending | approved, color1?, color2? }`. Admin-added schools are approved immediately; schools added from a kiosk ("Add new school" in the picker) are pending and never appear on leaderboards or in kiosk search until approved. Roster lists show a pending school's name with a pending pill; the game-intro dropdown never does. Admin sets a school's leaderboard colors with its Colors button (same `getTeamColors` fallback as teams). There is no Hide for schools; delete one instead (the code still treats a legacy `hidden` status as invisible).
- **Team suggestions:** the kiosk roster screen and the game-intro dropdown list teams approved for **this event's Day** (`dayApprovedTeamIds`). The admin Manage Teams modal lists more broadly (approved statewide or on any event, `selectableTeams`) so admins can pre-register returning teams. Picking a team fills in its school and colors.
- **Team colors start on the school's colors** on the roster screen and in Manage Teams, until someone picks colors by hand (`team.colorsPicked`). Setting or linking a school later does the same (`schoolColorsPatch` in [team-colors.js](src/utils/team-colors.js)). A team typed on a game intro gets its auto-matched school's colors.
- **Team identity is name + school** (`team.schoolId`, optional). "Team 1" at two schools is two teams. `renameTeam` and `setTeamSchool` merge only on a same-name, same-school collision. Shared logic lives in [leaderboard-shared.js](src/utils/leaderboard-shared.js) (`resolveTeamIdentity`).
- **How a team gets its school:**
  - Roster screen and admin Manage Teams modal: the school picker ([school-picker.js](src/utils/school-picker.js)) starts on None, fuzzy-suggests a school as the team name is typed ([school-match.js](src/utils/school-match.js)), and stops suggesting once someone picks by hand. What it shows is saved (`getOrCreateTeam(name, colors, { schoolId })`).
  - Game-intro free text (no picker): exact normalized school-name match only (`{ autoMatch: true }`).
  - Approving or creating a school links an unlinked team with exactly that name.
  - Admin can set any team's school from the team rows.

### Sessions (Day board)

An event can be split into **sessions** from the admin event creator ("+ Split into sessions"). Each session is its own event doc (`{ name, session, dayId, … }`) for joining, rosters, and the Session board, and displays as "Event · Session" (`eventLabel`). Sessions made in one "Create sessions" share a `dayId` and form one **Day** (`eventDayKey` / `dayEventIds` in [leaderboard-shared.js](src/utils/leaderboard-shared.js)), whatever their start dates, "Open now", or Starts edits. Older sessions without a `dayId` fall back to matching normalized event name plus local start date (`scheduledStart` first). `getLeaderboard({ scope: 'day', eventId })` aggregates the Day. An event with no session is a Day of one.

**One roster per Day.** Each event doc still stores its own `roster`, and `dayRoster` merges them when read: approved in any session counts as approved in all. Admin Remove and unapprove write to every session of the Day. The roster screen's ✕ (`takeTeamOffRoster`, behind a styled confirm) also reaches every session, but never takes away an approval: an approved entry is marked `removed: true`, still counts on leaderboards, stays in the dropdowns, shows as "off roster" in admin, and comes back approved when picked again. A pending entry is marked too, but left out everywhere, and a team with no other entry and no scores also leaves admin's lists (`listAdminTeams`, `withdrawnTeamIds`). Devices can't delete teams, so this is how a mistaken add goes away. Adding the name again brings it back, and deleting its last event deletes it. `deleteEvent` copies the merged roster to a remaining session first.

Session creator rules: a blank (or past) Starts opens the session now; a blank Ends closes a session when the next later-starting one starts; sessions may overlap (concurrent sessions or events are allowed, and devices then ask players which one they're at). Refusals (missing names, duplicate session names, an end before its start) show inline under the creator.

### Leaderboard modal

Tabs: active event (Session, labeled with its session name), its Day (labeled with the event name, only when the event has a session), All-Time. A **Teams / Schools** toggle sits in the header; the close button is on its own in the card's top right corner. It starts at the first tab's default (Teams for Session and Day, Schools for All-Time); until someone flips it, switching tabs moves it to that tab's default, and once flipped the choice carries across tabs. Closing the modal resets it.

### Scoring (Phase 2 — par-normalized)

Headline ranking metric is **normalized par × 100**, summed across all runs. For each score record: `displayed = max(0, raw) ÷ par × 100`. A "par" run scores ~100; great runs go higher. Negative runs floor at 0.

Both columns are shown — **Score** (normalized, sorted) and **Raw** (actual points, muted). The **school** board sums the same normalized points across a school's approved teams (same team visibility as the team board for that scope, so a school total equals the sum of its visible team rows) and adds unranked **Teams** and **Avg / team** columns. On All-Time (and month) a school also collects its school-play points, so there its total is its team rows plus school play, and Avg / team divides team points only (shown as a dash when a school has no teams). **Ties share a rank** (1, 1, 3) on the displayed score; raw points only order tied rows. All 6 games count (the "official games subset" idea from the original sketch was dropped — normalization handles fairness). Computed at read time inside `getLeaderboard()`, not on write, so changing a `par` recomputes the entire history instantly.

### Admin (`#advanced/admin`)

Sections: active event (create, optionally split into sessions), pending teams, all teams (with per-team school dropdown), schools (add / approve / colors / rename / merge / delete), events (editable Starts and Ends, end / open now / reopen, Manage Teams for any event, delete), recent scores (with per-row delete), per-event roster moderation, team color picker, offline cache warm-up. The team and school dropdowns open on a tap, typing, or Tab, never because the code focused the field (`combo.focus()`). On the roster screen, Enter moves from team to school to colors; in Manage Teams, Enter in the team field adds the team. Renames use a styled dialog (`openRenamePrompt`), not `window.prompt`. Manage Teams rows have a school dropdown, and a school added there is approved immediately (`createSchoolPicker({ approveNew: true })`). Roster, pending teams, all teams, schools, and recent scores have row checkboxes with bulk actions (`bindBulk`), including Ctrl-click to tick a row and Shift-click to tick a range; actions that rewrite event rosters run one at a time. Admin text is selectable for copying, popups included, and a live redraw waits while text in its section is selected; the rest of the site keeps `user-select: none` so touchscreen long-presses don't select text. Idle timer is force-disabled here. In Firestore mode the panel sits behind a **Firebase-Auth sign-in gate** (password only; the screen signs in as `ADMIN_EMAIL` under the hood and requires an `/admins/{uid}` doc per `firestore.rules`); session persists via `browserLocalPersistence`. In localStorage mode the panel renders with no auth.

Firestore rules deploy from the CLI: `firebase deploy --only firestore:rules` ([firebase.json](firebase.json) targets `sdshc-games-hub`).

### Game-side integration

Every advanced game's intro renders player rows via `team-input.js`. In team mode, each row pairs a player-name input with a school/team dropdown sourced from the event's approved roster, or with no event, this session's teams plus statewide-approved teams (free-typing a new name adds it as pending). The dropdown list grows wider than its field when a "Team · School" label needs it. In casual mode the team line is hidden and `teamId` stays null. Name fields start blank: what someone types is kept in `player.typedName`, and `assignPlayerNames` ([player-identity.js](src/utils/player-identity.js)) sets `player.name` to that, else the team's name (numbered when teammates also left theirs blank, with only the school on the line below), else "Player N". Each game creates one `createRunScores({ gameId, runId, getPlayers })` per run ([src/utils/score-save-status.js](src/utils/score-save-status.js)) and calls `update()` when a score changes, `finish()` at the results screen, and `discard()` when players leave. Any other route change (idle reset, browser Back) settles the run with the points earned so far.

**Live scores:** `update()` saves score docs with `live: true` (throttled, and only when a player has a team or school), and `finish()` settles them with `live: false`. `firestore.rules` lets a kiosk change or delete a score only while it is live, so deploy the rules before a site build that depends on them. The leaderboard modal stays current through `watchLeaderboard`.

**Live screens:** the admin panel, Manage Teams, roster screen, school chooser, and game-intro team rows redraw on changes from any device through `watchWhileShown` ([live-data.js](src/utils/live-data.js), backed by `watchChanges` in both data layers). Admin holds a section's redraw while someone is typing or pressing in it, and every async renderer takes a turn (`takeTurn`) so an older load can't overwrite a newer one.

**Random guessing:** Trivia Blitz (−50) and Spin the Wheel (−100) take points for a wrong answer, never below 0, and a Spin game ends at 1,500 points, solo or not. Field Guide and Jeopardy have no penalty (owner's choice: clue costs already apply, and Jeopardy stays close to the real game). They use [guess-guard.js](src/utils/guess-guard.js) instead: 4 fast, wrong answers among a player's last 5 show a warning, and a second streak calls `runScores.block(i)`, so that player's score drops to 0 in the game and on the leaderboard, and stays there for the run (each game zeroes blocked players in `updateScores`). Each player's answers are tracked separately, so alternating turns don't break a streak. Slow wrong answers never count, and players with no team or school aren't checked. "Fast" is each game's `FAST_ANSWER_MS`. Connections and Word or Worm limit guesses already. In Trivia Blitz's Topic Mode, players can go back and replay a question, but it scores only the first time anyone answers it. In Field Guide, going back to an answered photo shows it as it was left (answer, clues, and a Next button), and skipped photos still score, with the clues and answer choices as they were left.

**Player colors and team lines** come from [player-identity.js](src/utils/player-identity.js): team colors on player dots (teammates get different arrangements of the same two colors). `teamDotStyle` draws every team and school dot on the site: a flat circle split down the middle, and "Team · School" under names in turn popups and score rows. Use its `escapeHtml` for any name placed in HTML.

## Responsive Layout

Hub was originally kiosk-only; Advanced Mode now needs to work on classroom laptops, tablets, and landscape phones too. Full design in [.claude/plans/jaunty-bouncing-sparrow.md](../../.claude/plans/jaunty-bouncing-sparrow.md). 

### Design size and app zoom

**The design size is 1536×738.** Check every layout change at that size (Firefox: F12, Ctrl+Shift+M, set 1536 × 738). That is what the kiosk (Windows at 125%) and a 125% laptop show, and what bigger screens get scaled to.

**Bigger screens are zoomed, not re-laid-out.** [src/utils/app-zoom.js](src/utils/app-zoom.js) sets CSS `zoom` on `<body>`:

```
zoom = max(1, min(innerWidth / 1536, innerHeight / 738))
```

A 1920×1080 monitor at 100% gets zoom 1.25 and lays out at 1536×864, the same as the kiosk, drawn 1.25× larger. The height term stops short or ultrawide windows from squeezing the layout below 738px tall. At or below the design size, zoom is 1 and nothing changes.

**This replaces the old kiosk safety rule** ("never change base styles; only add `@media (max-width: …)` overrides"). That rule kept the 1920×1080 base layout pixel-identical for a kiosk running at 100%. The kiosk now runs at 125%, and zoom gives 1920 monitors the same layout, so no device shows the base-only 1920 layout anymore. Base styles and the "below 1920" overrides can both be edited freely; what matters is how the result looks at the design size. Phones and tablets keep their `max-width` override blocks as before.

**CSS rules that follow from the zoom:**
- `<body>` is a size container named `viewport` (base.css). Use `cqw` / `cqh` / `cqmin` / `cqmax` instead of `vw` / `vh` / `vmin` / `vmax`: a zoomed element multiplies viewport units, so `100vh` would overflow by the zoom factor. At zoom 1 the container units equal the viewport units.
- Blocks that must see the zoomed width use `@container viewport (…)`, not `@media`. Today that is every `max-width: 1919px` block. `@media` width queries see the real window, so they are only safe for thresholds at or below 1279px, where zoom is always 1.
- Don't style `<body>` or `#app` with viewport units; body is pinned with `position: fixed; inset: 0` and #app fills it.

**JS rules that follow from the zoom.** Event `clientX` / `clientY`, `getBoundingClientRect()`, and `innerWidth` / `innerHeight` are screen px. `style.left` / `top` / `width`, `offsetWidth`, `clientWidth`, and `ResizeObserver` sizes are CSS px (screen px ÷ zoom). Convert with `toCss()`, `cssRect()`, or `cssViewport()` from app-zoom.js whenever a screen-px number is written into a style or mixed with a CSS-px number. Ratios (`canvas.width / rect.width`, percentages) need no conversion. Overlays appended to `document.body` are inside the zoom, so they scale automatically.

Firefox has supported CSS `zoom` since version 126; on older browsers app-zoom.js stays at 1.

### Breakpoints

Documented as CSS custom properties on `:root` in [base.css](src/styles/base.css) (for grep only — CSS can't read them inside `@media`):

| Token | Value | Treatment |
|---|---|---|
| `--bp-laptop` | `1279px` | ≤ this: laptop / tablet landscape — scrolling enabled, shells reflow |
| `--bp-tablet` | `899px` | ≤ this: tablet portrait / large landscape phone — sidebar collapses (orientation-aware) |
| `--bp-gate` | `599px` | ≤ this: game screens gated; shell screens (intro, game-select, roster, play-mode, admin) still work |

### Page-scroll override

At ≤ 1279px, `.screen` becomes `overflow-y: auto` with `justify-content: safe center` (vertical centering when content fits, top-aligned when it overflows). Screens stay absolutely positioned so screen-enter/exit transitions still overlay cleanly.

### Narrow gate

[src/utils/narrow-gate.js](src/utils/narrow-gate.js) exports `mountNarrowGate(parent, opts)` (preferred — defers append by a microtask so the gate survives a synchronous `parent.innerHTML = …`) and `createNarrowGate(opts)` (legacy synchronous). The gate is CSS-driven: `display: none` by default, flipped to `display: flex` at the appropriate breakpoint.

Two variants, one default + one wide:
- Default — `.too-narrow-gate` activates at ≤ 599px. Used by every advanced game and most kid games.
- Wide — `.too-narrow-gate-wide` activates at ≤ 899px (`mountNarrowGate(el, { wide: true })`). Used by games whose layouts can't compress to tablet width (e.g. kid food-web with hardcoded zone pixel widths, advanced field-guide below ~700px).

Shell screens (intro, both game-selects, roster, play-mode, admin) **never** mount the gate so they stay usable in portrait.

### Advanced game sidebar pattern

The 280px fixed sidebar in advanced games adapts by orientation, not just width:

| Viewport | Sidebar treatment |
|---|---|
| ≥ 1280px (laptop / kiosk) | Stays 280px, unchanged |
| 900–1279px (tablet landscape, small laptop) | Stays on left, may shrink to ~240px |
| ≤ 899px **landscape** | Stays on left, shrunk to ~160–180px; fonts compact |
| ≤ 899px **portrait** | Collapses to slim horizontal bottom bar (~60–80px) |
| ≤ 599px portrait | Gated (game doesn't load) |

The orientation-aware split is `@media (max-width: 899px) and (orientation: portrait)` vs `… and (orientation: landscape)`. Reuse this pattern per-game inside [advanced.css](src/styles/advanced.css), scoped to the game's class prefix.

### Canvas-based games

Canvas dimensions can't be media-query'd. Use a `ResizeObserver` on the canvas's container and recompute on resize. [src/games/advanced/spin-wheel.js](src/games/advanced/spin-wheel.js) is the reference: `applyCanvasSize(size)` floors at 220, caps at 700, and `drawWheel()` is called from the observer. The `WHEEL_CSS_SIZE = 420` default keeps the kiosk render identical until the observer fires. Size canvas buffers with `devicePixelRatio * getZoom()` so they stay sharp when body is zoomed.

### CSS organization

Media-query and container-query blocks live at the **bottom** of the existing CSS file that owns the affected styles (matches the precedent in [leaderboard.css](src/styles/leaderboard.css)).

## Asset References

- Sprites: `use-these-assets/sprites/` (83 PNGs) — Kid Mode only
- SVGs: `use-these-assets/svg files/` (104 SVGs) — Kid Mode only
- GIFs: `use-these-assets/*.gif` (27 animations) — Kid Mode only
- Backgrounds: `use-these-assets/pixel-background*.jpg` (9 images) — Kid Mode only
- Field Guide photos: `public/assets/field-guide/{category}/*.webp` — Advanced Mode (sole image-asset exception)
- Kid content: `Youth Activities PDFs/Clues & Answers.md`
- Advanced content: `Full-Set-Soil-Health-Lesson-Plans.pdf`

## Development

```bash
npm run dev      # start Vite dev server
npm run build    # production build to dist/
npm run preview  # preview production build
```

## Deployment

- **Online:** GitHub Actions deploys `dist/` to GitHub Pages on push to main
- **Offline:** `npm run dev` on the target machine for localhost access

## Key References

- `REDO.md` — detailed kid game descriptions, asset mappings, UX flow
- `Youth Activities PDFs/Clues & Answers.md` — all kid educational content mapped to assets
- `Full-Set-Soil-Health-Lesson-Plans.pdf` — USDA soil science curriculum for advanced content
- `.claude/plans/the-website-advanced-mode-fluttering-dove.md` — leaderboard system design (Phases 1A/1B/2)
- `.claude/plans/jaunty-bouncing-sparrow.md` — responsive overhaul plan (in progress)
- Design inspiration: Cupnooble's Sprout Lands (https://cupnooble.itch.io/sprout-lands-asset-pack)

## Other notes
- Always ask the user clarifying questions when needed or helpful
- Agent instructions (subagents, design/build workflow) are in the parent `.claude/CLAUDE.md` — not repeated here
