# League Almanac

A cross-season history of the league (All-Time standings, per-season brackets,
school histories, head-to-head, coaches, honors, NFL draft picks, recruiting-$ /
payouts, record book), rendered as an **MFL home-page message** that reads its
data **live from Google Sheets**.

This folder is a **standalone Apps Script project** bound to a **separate "League
Almanac" Google Sheet** (not the main league workbook). It:

1. **Imports** league history into `Almanac_*` tabs in the Almanac sheet
   (`AlmanacImport.gs`), pulling from your **main league workbook** and from the
   **old per-season Google Sheets**.
2. **Serves** that history as JSON from a web-app endpoint (`AlmanacWebApp.gs`,
   `?feed=almanac`).
3. The **MFL home message** (`../MFL Website Design/home-message-almanac.html`,
   built by `../MFL Website Design/build-almanac.js`) fetches that feed and renders it.

---

## Files

| File | Role |
|---|---|
| `AlmanacConfig.gs` | Config + shared helpers. Main-workbook ID (script property), FranchiseLookup reader, imgur-URL normalizer. |
| `AlmanacImport.gs` | **Importers** — this is what you run to load data. |
| `AlmanacWebApp.gs` | **Feed** — `doGet` → `?feed=almanac` JSON. Deploy this as the web app. |
| `../MFL Website Design/build-almanac.js` | Builds the MFL home-message HTML from the component + feed URL. |

---

## The mental model: two sources, one per season

Every season's data comes from **one** of two places:

- **Your MAIN league workbook** (the automated Apps Script sheet) →
  `importSeasonFromWorkbook` / `importAllWorkbookSeasons`. Supplies
  standings + games + honors + draft + bonus.
- **An old standalone Google Sheet** (pre-automation season) →
  `importLegacySeason` / `importAllLegacySeasons`. Supplies standings + bonus +
  games + team identity. (Old sheets never stored award winners or draft picks.)

> **Rule: import any given year from only one source** for its standings/games.
> The feed has a dedup safety net (so a double import won't make 200-team
> standings), but still pick one. The exception is a **hybrid year** where the
> main workbook has only *part* of a season — see 2025 below.

### How THIS league's years break down

| Year | Standings / Games / Bonus | Honors | Draft |
|---|---|---|---|
| **2026** | Main workbook | Main workbook | Main workbook |
| **2025** | **Old 2025 sheet** (legacy) | Main workbook | Main workbook |
| **2022–2024** | **Old sheets** (legacy) | *not available (never automated)* | **Player Awards sheet** (legacy, see Step 2b) |
| **2021** | **Old sheet** (legacy) | *not available* | *not available (no per-player list)* |

2025 is "hybrid" and **just works**: the workbook import fills Honors/Draft, the
legacy import fills Seasons/Games/Bonus — different tabs, no conflict.

---

## One-time setup

1. Open the **Almanac Google Sheet** → **Extensions → Apps Script**.
2. Set the main workbook ID once (so the feed can read FranchiseLookup etc.).
   The Run button can't pass arguments, so either:
   - Run `setAlmanacMainSheetId` after temporarily editing the call, **or**
   - Add a script property `ALMANAC_MAIN_SHEET_ID` = the main workbook's ID
     (Project Settings → Script properties). *(Already done if the feed works.)*
   The ID is the long token in the workbook URL:
   `docs.google.com/spreadsheets/d/`**`<ID>`**`/edit`.
3. Run **`ensureAlmanacTabs`** once — creates the `Almanac_*` tabs.

---

## Importing (the backfill)

### Step 1 — automated years (2025 + 2026)

Select **`importAllWorkbookSeasons`** in the function dropdown → **Run**.
It auto-detects which years the main workbook contains and imports them
(2026 fully; 2025's honors + draft).

### Step 2 — old sheets (2021–2025)

Each old season's Google-Sheet ID is stored as a **script property** named
`ALMANAC_LEGACY_<year>` — so it **persists across code re-pastes** (unlike editing the
file). The ID is the long token in the sheet URL: `.../spreadsheets/d/`**`<ID>`**`/edit`.

> ⚠️ Use the **live Google Sheet** ID — the `.xlsx` files in `Past League Sheets/` are
> offline copies and won't work (their formula tabs, e.g. "Weekly Results Calculator",
> only evaluate on the live sheet).

Set the IDs **once** by either method:

- **A — Project Settings (no code):** Apps Script → **Project Settings → Script properties
  → Add script property**. Add `ALMANAC_LEGACY_2021` = `<id>`, `ALMANAC_LEGACY_2022` = `<id>`, …
  for each old-sheet year.
- **B — bulk via code:** paste the IDs into `LEGACY_SHEET_IDS` at the top of
  `AlmanacImport.gs`, run **`saveLegacySheetIds`** once (copies them into script
  properties), then you can blank the const again.

Then run **`showLegacySheetIds`** to confirm, and **`importAllLegacySeasons`** → **Run**
(or one at a time: `importLegacy2021`, `importLegacy2022`, …). Only configure years that
live in the old sheets, not your main workbook.

### Step 2b — old NFL draft picks (2022–2024, from the Player Awards sheets)

Pre-automation **draft picks** are not in the League Sheets — they live on the
**"School Legend"** tab of the separate **"CFFB Player Awards &lt;year&gt;"** Google
Sheets (columns *Graduating Players (Rd)* and *Early Declare Player (Rd)*). Player
**position + image** are joined from that file's *Player Database* tab.

Set each year's Player-Awards sheet ID as a **script property** `ALMANAC_AWARDS_<year>`
(Project Settings → Script properties), **or** paste into `AWARDS_SHEET_IDS` at the top
of `AlmanacImport.gs` and run **`saveAwardsSheetIds`** once. Then run
**`importAllLegacyDrafts`** (or `importLegacyDraft2022` / `2023` / `2024`).

Each drafted player's name is matched (by normalized name) against the main workbook's
**RookieLedger** + **PlayerCopies** tabs to recover the **MFL player ID**, so the home page
shows the normal **MFL headshot** (same as current-year picks). Position comes from that
record or the Player Awards *Player Database* tab; the Player Database's external image is a
**fallback photo** only for players whose name doesn't resolve to an MFL ID. The import log
reports how many picks matched (`… with MFL ID …`).

> **2021 draft is not available** — its Player Awards file has only a numeric "Draft
> Capital" total, no per-player list. Legacy picks also have **no overall pick # or NFL team**
> (not needed).

### Step 3 — verify

- Run **`showAlmanacStatus`** → the Execution Log prints a per-year/source table
  (Teams, Games, Champion, Honors?, Draft?, Bonus?). You want:
  - 2026 → games + honors + draft
  - 2025 → games (legacy) **and** honors + draft (workbook)
  - 2022–2024 → games + draft (legacy, via Player Awards); 2021 → games only
- Run **`testBuildAlmanacPayload`** → logs section counts + payload size.

---

## Publishing to MFL

The web app is **frozen at the deployed version** — code changes don't go live
until you redeploy.

1. **Feed (any `.gs` change):** Apps Script → **Deploy → Manage deployments →**
   (pencil) **→ Version: New version → Deploy**. Then open
   `…/exec?feed=almanac&nocache` to confirm JSON.
2. **Home message (component change):** from `../MFL Website Design/`, run
   `npm run build:almanac` (or `node build-almanac.js`). Set `AL_WEBAPP_URL` to
   your `/exec` URL, or edit `ALMANAC_EXEC_URL` in `build-almanac.js`. Then paste
   the regenerated `home-message-almanac.html` into the MFL Home Page Message.

Deployment access must be **Execute as: Me**, **Who has access: Anyone**
(so the MFL page can fetch the feed anonymously).

---

## Going forward (every new season)

Once a season has run fully through your automated main workbook, just run
**`importCurrentSeason`** (one click — grabs the latest year), then redeploy.
The old-sheet / legacy process is a **one-time backfill for 2021–2025** only.

---

## Function cheat-sheet

| Run this | Does |
|---|---|
| `ensureAlmanacTabs` | Create the `Almanac_*` tabs (one-time). |
| `importAllWorkbookSeasons` | Import every year present in the main workbook. |
| `importCurrentSeason` | Import just the latest year from the main workbook. |
| `saveLegacySheetIds` | Copy IDs pasted into `LEGACY_SHEET_IDS` into persistent script properties (one-time). |
| `setLegacySheetId` | Set one year's legacy sheet ID as a script property (edit args, run once). |
| `showLegacySheetIds` | Log the currently configured legacy sheet IDs. |
| `importAllLegacySeasons` | Import every old sheet whose ID is configured (script property or const). |
| `importLegacy2021` … `importLegacy2025` | Import one old sheet. |
| `saveAwardsSheetIds` | Copy IDs pasted into `AWARDS_SHEET_IDS` into persistent script properties (one-time). |
| `setAwardsSheetId` | Set one year's Player-Awards sheet ID as a script property (edit args, run once). |
| `showAwardsSheetIds` | Log the configured Player-Awards (legacy-draft) sheet IDs. |
| `importAllLegacyDrafts` | Import old NFL draft picks (2022–2024) from the Player Awards School Legend tabs. |
| `importLegacyDraft2022` … `2024` | Import one year's legacy draft picks. |
| `showAlmanacStatus` | Print what's imported (reads `Almanac_Index`). |
| `testBuildAlmanacPayload` | Dry-run the feed; log counts + byte size. |
| `clearAlmanacCache` | Drop the cached feed (also happens automatically on import). |

---

## Data tabs (`Almanac_*`) — written by the importers, read by the feed

| Tab | One row = |
|---|---|
| `Almanac_Teams` | a team's identity for one year (name/abbr/logo tied to the immutable FID) |
| `Almanac_Seasons` | a team's season (W/L, PF/PA, conf record, final rank, result) |
| `Almanac_Honors` | one award winner (Heisman / position / all-conference tiers) |
| `Almanac_Draft` | one NFL draft pick |
| `Almanac_Bonus` | a team's season recruiting-$ / payout totals |
| `Almanac_Rivalries` | a rivalry pairing |
| `Almanac_Games` | a single game result (feeds H2H + record book + playoff/bowl stats) |
| `Almanac_Index` | human-readable import status per year/source (not fed to the app) |

Every fact row carries a `Source` column: `CURRENT` (main workbook) or
`LEGACY:<year>` (old sheet). Re-running an importer replaces only that
year+source slice, so imports are safe to repeat.

---

## Legacy game sources (how 2021–2025 games are parsed)

The old sheets store game results two different ways; `importLegacySeason`
handles both automatically:

- **"Season Tracker" (2023, 2024, 2025)** — one row per team per week with an
  "Opponent School" + Score/Opp. Score. Materialized values; reliable. Covers
  regular season **and** playoffs.
- **"Weekly Results Calculator" (2021, 2022)** — no opponent column; each game is
  **two consecutive rows** (by the `Place` column). It's a live-formula tab fed by
  the MFL API, so it only yields data on the **live** sheet. If `showAlmanacStatus`
  shows 0 games for 2021/2022, the old MFL link no longer evaluates and those two
  years' games would need manual entry.

Game rounds are classified by week (REG / CCG / POST). To mark bowls or refine
playoff rounds, edit the `Round` column in `Almanac_Games` by hand
(`QF` / `SF` / `FINAL` / `BOWL`) — the record book reads it for playoff/bowl wins.
