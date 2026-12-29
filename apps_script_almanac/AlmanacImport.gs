/**
 * LEAGUE ALMANAC — IMPORTERS (standalone project, bound to the Almanac sheet)
 *
 * Writes the Almanac_* store tabs in THIS workbook from two sources:
 *
 *   importSeasonFromWorkbook(year)  — reads the MAIN league workbook's structured
 *     tabs (ScheduleResults, ConferenceStandings, Awards, TheoreticalDraft,
 *     RecruitingDollars) by ID. importCurrentSeason() does the latest year;
 *     importAllWorkbookSeasons() does every year present.
 *
 *   importLegacySeason(year, sourceSpreadsheetId)  — reads standings + bonus +
 *     GAME RESULTS from an OLD standalone per-season Google Sheet (LEGACY_PROFILES
 *     era maps). Games come from the old sheet's "Season Tracker" tab (present 2023-
 *     2025: Week/School #/Score/Opponent School/Opp. Score, regular season AND
 *     playoffs) -> Almanac_Games, which feeds H2H + the record book + playoff/bowl
 *     records. 2021-2022 have only a formula-driven "Weekly Results Calculator"
 *     (tried as a fallback); if it has no cached values those two years import no
 *     games. Honors/Draft for those years still come from the MAIN workbook via
 *     importSeasonFromWorkbook (old sheets never stored winner/pick names).
 *
 *     IMPORTANT: import each year's games from EXACTLY ONE source. If a year is
 *     imported via BOTH importSeasonFromWorkbook (Source=CURRENT) and
 *     importLegacySeason (Source=LEGACY:<year>), the feed dedups identical games by
 *     year+week+winner+loser so H2H/records don't double-count — but prefer one.
 *
 * SETUP: run setAlmanacMainSheetId("<MAIN_WORKBOOK_ID>") once (AlmanacConfig.gs).
 * Every fact row carries Source ("CURRENT" | "LEGACY:<year>"); imports are
 * idempotent (a re-import deletes that year+source slice first).
 */

const ALM_HEADERS = {
  // Per-year team identity log: one row per FID per season, capturing that year's
  // Team Name + Logo (+ abbr/conf/division/colors) from the sheet it was imported
  // from. This ties identity to the immutable FID OVER TIME (names/logos can change
  // year to year) and preserves era-accurate logos from each old sheet. The feed
  // uses the LATEST year's row per FID for display and keeps the history for lookup.
  "Almanac_Teams":     ["Year", "FID", "TeamName", "Abbr", "Conference", "Division", "Logo",
                        "SquareLogo", "Color", "TextColor", "Source"],
  "Almanac_Seasons":   ["Year", "FID", "School", "Abbr", "Conference", "Division", "Coach", "Wins", "Losses",
                        "ConfWins", "ConfLosses", "DivWins", "DivLosses", "PF", "PA", "FinalRank", "Result",
                        "DivChamp", "TitleScore", "TitleOppFID", "Source", "UpdatedAt"],
  "Almanac_Honors":    ["Year", "Award", "Conference", "Player", "Position", "FID", "School", "Detail", "MFLID", "Source"],
  "Almanac_Draft":     ["Year", "Round", "Pick", "Player", "Position", "FID", "School", "NFLTeam", "MFLID", "Photo", "Source"],
  "Almanac_Bonus":     ["Year", "FID", "School", "WinsRD", "RivalryRD", "GameDayRD", "SchedulingRD",
                        "AwardsRD", "DraftCapRD", "PostseasonRD", "TotalRecRD", "DivPayout",
                        "ConfPayout", "RankPayout", "TotalPayout", "Source"],
  "Almanac_Rivalries": ["TeamA_FID", "TeamA", "TeamB_FID", "TeamB", "RivalryName"],
  // Round classifies each game: REG | CCG | POST (generic playoff) | QF | SF | FINAL | BOWL | CONSOLATION | GAMEDAY.
  // importSeasonFromWorkbook sets REG/CCG/POST by week (ScheduleResults has no round flag); refine POST rows to
  // QF/SF/FINAL/BOWL by hand, and hand-add old-year postseason games. The feed uses it for playoff/bowl records.
  "Almanac_Games":     ["Year", "Week", "Round", "WinnerFID", "Winner", "WinnerScore", "LoserFID", "Loser",
                        "LoserScore", "Tags", "Source"],
  "Almanac_Index":     ["Year", "Source", "Teams", "Games", "Champion", "Honors", "Draft", "Bonus", "LastImported"]
};

// ============================================================================
// TAB SETUP
// ============================================================================

function ensureAlmanacTabs() {
  const ss = almSS();
  Object.keys(ALM_HEADERS).forEach(function (name) {
    let sheet = ss.getSheetByName(name);
    if (!sheet) sheet = ss.insertSheet(name);
    const headers = ALM_HEADERS[name];
    const have = sheet.getLastColumn() ? sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String) : [];
    if (have.join("|") !== headers.join("|")) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
    }
  });
  Logger.log("Almanac tabs ready: " + Object.keys(ALM_HEADERS).join(", "));
}

// ============================================================================
// PUBLIC ENTRY POINTS
// ============================================================================

/** Carry over the most recent season found in the MAIN workbook. */
function importCurrentSeason() {
  ensureAlmanacTabs();
  const year = almDetectLatestYearInMain("ScheduleResults") ||
               almDetectLatestYearInMain(ALM_CONFIG.mainSheets.awards);
  if (!year) throw new Error("Could not detect a latest year in the main workbook.");
  importSeasonFromWorkbook(year);
  rebuildAlmanacIndex();
  clearAlmanacCache();
  Logger.log("Imported current season " + year + ".");
}

/** (Re)build every season the MAIN workbook's multi-year tabs contain. */
function importAllWorkbookSeasons() {
  ensureAlmanacTabs();
  const years = almYearsInMain("ScheduleResults")
    .concat(almYearsInMain(ALM_CONFIG.mainSheets.awards))
    .concat(almYearsInMain(ALM_CONFIG.mainSheets.theoreticalDraft));
  const uniq = Array.from(new Set(years)).filter(Boolean).sort();
  uniq.forEach(function (y) { importSeasonFromWorkbook(y); });
  rebuildAlmanacIndex();
  clearAlmanacCache();
  Logger.log("Imported workbook seasons: " + uniq.join(", "));
}

// ============================================================================
// LEGACY SHEETS — stored as SCRIPT PROPERTIES so they SURVIVE code re-pastes
// ============================================================================
//
// Each old per-season Google Sheet's ID is kept in a script property named
// ALMANAC_LEGACY_<year> (e.g. ALMANAC_LEGACY_2021). Script properties persist in the
// project independently of the code, so re-pasting this file never wipes them.
// The ID is the long token in the sheet's URL: docs.google.com/spreadsheets/d/<ID>/edit
// (NOT the .xlsx files in "Past League Sheets/" — those are offline copies; the importer
// needs the LIVE Google Sheet so its formula tabs, e.g. Weekly Results Calculator, evaluate.)
//
// TWO WAYS TO SET THEM (do either, once):
//   A) Project Settings -> Script properties -> add ALMANAC_LEGACY_2021 = <id>, etc.
//   B) Paste IDs into LEGACY_SHEET_IDS below, run saveLegacySheetIds() once, then the
//      const can go back to blank (the values now live in script properties).
// Then run importAllLegacySeasons() (or importLegacy2021(), etc.). Only set years that
// live in the OLD sheets, not in your MAIN workbook (import each season from ONE source).
const ALM_LEGACY_PREFIX = "ALMANAC_LEGACY_";

// Bulk-entry helper only (see option B). Leave blank once saved to script properties.
const LEGACY_SHEET_IDS = {
  2021: "", 2022: "", 2023: "", 2024: "", 2025: ""
};

/** One-time: copy any non-blank LEGACY_SHEET_IDS entries into script properties. */
function saveLegacySheetIds() {
  const props = PropertiesService.getScriptProperties();
  let n = 0;
  Object.keys(LEGACY_SHEET_IDS).forEach(function (y) {
    const id = String(LEGACY_SHEET_IDS[y] || "").trim();
    if (id) { props.setProperty(ALM_LEGACY_PREFIX + y, id); n++; }
  });
  Logger.log("Saved " + n + " legacy sheet ID(s) to script properties. Run showLegacySheetIds() to verify.");
}

/** Set one legacy year's sheet ID as a script property (edit the args, run once). */
function setLegacySheetId(year, id) {
  if (!year || !id) throw new Error("Usage: setLegacySheetId(2021, '<sheetId>')");
  PropertiesService.getScriptProperties().setProperty(ALM_LEGACY_PREFIX + Number(year), String(id).trim());
  Logger.log("Set " + ALM_LEGACY_PREFIX + year + ".");
}

/** Read all configured legacy sheet IDs: script properties win; const is a fallback. */
function getLegacySheetIds() {
  const out = {};
  Object.keys(LEGACY_SHEET_IDS).forEach(function (y) {
    const id = String(LEGACY_SHEET_IDS[y] || "").trim();
    if (id) out[String(y)] = id;
  });
  const props = PropertiesService.getScriptProperties().getProperties();
  Object.keys(props).forEach(function (k) {
    if (k.indexOf(ALM_LEGACY_PREFIX) !== 0) return;
    const y = k.slice(ALM_LEGACY_PREFIX.length);
    const id = String(props[k] || "").trim();
    if (id) out[y] = id;   // property overrides const
  });
  return out;
}

/** Log the currently configured legacy sheet IDs. */
function showLegacySheetIds() {
  const m = getLegacySheetIds(), ks = Object.keys(m).sort();
  if (!ks.length) { Logger.log("No legacy sheet IDs set (no ALMANAC_LEGACY_* properties and LEGACY_SHEET_IDS blank)."); return; }
  Logger.log("Configured legacy seasons:");
  ks.forEach(function (y) { Logger.log("  " + y + " -> " + m[y]); });
}

/** Import every legacy year that has an ID configured (script property or const). */
function importAllLegacySeasons() {
  ensureAlmanacTabs();
  const ids = getLegacySheetIds();
  const done = [];
  Object.keys(ids).sort().forEach(function (y) { importLegacySeason(Number(y), ids[y]); done.push(y); });
  if (!done.length) throw new Error("No legacy sheet IDs configured. Add ALMANAC_LEGACY_<year> script properties " +
    "(Project Settings), or fill LEGACY_SHEET_IDS and run saveLegacySheetIds() first.");
  Logger.log("Legacy seasons imported: " + done.join(", "));
}

// Per-year one-click wrappers (select one in the editor's function dropdown and Run).
function importLegacy2021() { importLegacySeason(2021, getLegacySheetIds()["2021"]); }
function importLegacy2022() { importLegacySeason(2022, getLegacySheetIds()["2022"]); }
function importLegacy2023() { importLegacySeason(2023, getLegacySheetIds()["2023"]); }
function importLegacy2024() { importLegacySeason(2024, getLegacySheetIds()["2024"]); }
function importLegacy2025() { importLegacySeason(2025, getLegacySheetIds()["2025"]); }

// ============================================================================
// LEGACY DRAFT IMPORTER (from the "CFFB Player Awards <year>" Google Sheets)
// ============================================================================
//
// Old-year NFL draft picks are NOT in the legacy League Sheets — they live on the
// "School Legend" tab of the separate "CFFB Player Awards <year>" sheets, in the
// "Graduating Players (Rd)" and "Early Declare Player (Rd)" columns. Each cell is a
// newline list of "PlayerName (Round)" (round is a digit "(2)" in 2023/2024 or an
// ordinal "(2nd)" in 2022). In a 12-copy league the same NFL player appears under many
// schools, which is exactly what the feed's group-by-player draft view expects.
//
// Player POSITION + a player image come from the same file's "Player Database" tab
// (Player -> Position -> ID/image URL). There is NO overall pick #, NO NFL team, and NO
// MFL player ID in these files, so those stay blank (the image fills the Photo column).
//
// 2021's Player Awards file has NO per-player draft list (only a numeric Draft Capital
// total), so 2021 draft cannot be backfilled from it. 2025 draft comes from the main
// workbook (importSeasonFromWorkbook), so legacy draft covers 2022-2024.
//
// Source IDs are script properties ALMANAC_AWARDS_<year> (persist across code re-pastes),
// set the same two ways as the legacy League Sheets — Project Settings, or paste into
// AWARDS_SHEET_IDS below and run saveAwardsSheetIds().
const ALM_AWARDS_PREFIX = "ALMANAC_AWARDS_";

// Bulk-entry helper only. Leave blank once saved to script properties.
const AWARDS_SHEET_IDS = {
  2022: "", 2023: "", 2024: ""
};

/** One-time: copy any non-blank AWARDS_SHEET_IDS entries into script properties. */
function saveAwardsSheetIds() {
  const props = PropertiesService.getScriptProperties();
  let n = 0;
  Object.keys(AWARDS_SHEET_IDS).forEach(function (y) {
    const id = String(AWARDS_SHEET_IDS[y] || "").trim();
    if (id) { props.setProperty(ALM_AWARDS_PREFIX + y, id); n++; }
  });
  Logger.log("Saved " + n + " Player-Awards sheet ID(s) to script properties. Run showAwardsSheetIds() to verify.");
}

/** Set one year's Player-Awards sheet ID as a script property (edit the args, run once). */
function setAwardsSheetId(year, id) {
  if (!year || !id) throw new Error("Usage: setAwardsSheetId(2023, '<sheetId>')");
  PropertiesService.getScriptProperties().setProperty(ALM_AWARDS_PREFIX + Number(year), String(id).trim());
  Logger.log("Set " + ALM_AWARDS_PREFIX + year + ".");
}

/** Read all configured Player-Awards sheet IDs: script properties win; const is a fallback. */
function getAwardsSheetIds() {
  const out = {};
  Object.keys(AWARDS_SHEET_IDS).forEach(function (y) {
    const id = String(AWARDS_SHEET_IDS[y] || "").trim();
    if (id) out[String(y)] = id;
  });
  const props = PropertiesService.getScriptProperties().getProperties();
  Object.keys(props).forEach(function (k) {
    if (k.indexOf(ALM_AWARDS_PREFIX) !== 0) return;
    const id = String(props[k] || "").trim();
    if (id) out[k.slice(ALM_AWARDS_PREFIX.length)] = id;   // property overrides const
  });
  return out;
}

/** Log the currently configured Player-Awards sheet IDs. */
function showAwardsSheetIds() {
  const m = getAwardsSheetIds(), ks = Object.keys(m).sort();
  if (!ks.length) { Logger.log("No Player-Awards sheet IDs set (no ALMANAC_AWARDS_* properties and AWARDS_SHEET_IDS blank)."); return; }
  Logger.log("Configured Player-Awards (legacy draft) seasons:");
  ks.forEach(function (y) { Logger.log("  " + y + " -> " + m[y]); });
}

/** Import every legacy-draft year that has a Player-Awards ID configured. */
function importAllLegacyDrafts() {
  ensureAlmanacTabs();
  const ids = getAwardsSheetIds(), done = [];
  Object.keys(ids).sort().forEach(function (y) { importLegacyDraft(Number(y), ids[y]); done.push(y); });
  if (!done.length) throw new Error("No Player-Awards sheet IDs configured. Add ALMANAC_AWARDS_<year> script " +
    "properties (Project Settings), or fill AWARDS_SHEET_IDS and run saveAwardsSheetIds() first.");
  Logger.log("Legacy draft imported: " + done.join(", "));
}

// Per-year one-click wrappers.
function importLegacyDraft2022() { importLegacyDraft(2022, getAwardsSheetIds()["2022"]); }
function importLegacyDraft2023() { importLegacyDraft(2023, getAwardsSheetIds()["2023"]); }
function importLegacyDraft2024() { importLegacyDraft(2024, getAwardsSheetIds()["2024"]); }

/**
 * Import one legacy year's NFL draft picks from its "CFFB Player Awards" Google Sheet.
 * Reads the "School Legend" tab's Graduating / Early-Declare player columns, resolves each
 * school to a FID, joins the "Player Database" tab for position + image, and writes
 * Almanac_Draft rows tagged LEGACY:<year> (idempotent by year+source).
 */
function importLegacyDraft(year, awardsSheetId) {
  ensureAlmanacTabs();
  year = Number(year);
  if (!awardsSheetId) throw new Error("Pass the Player-Awards Google Sheet ID for " + year +
    " (set ALMANAC_AWARDS_" + year + ", or AWARDS_SHEET_IDS + saveAwardsSheetIds()).");

  const ss = SpreadsheetApp.openById(awardsSheetId);
  const legend = almReadSchoolLegendTab(ss);
  if (!legend) throw new Error("'School Legend' tab not found in the Player-Awards sheet for " + year);

  const franchises = almReadFranchiseLookup();
  const src = "LEGACY:" + year;

  // School -> FID: prefer this year's era-accurate identity (Almanac_Teams, written by
  // importLegacySeason) then fall back to the live FranchiseLookup. Match by abbr first
  // (most stable across renames), then by full school name.
  const abbrToFid = {}, nameToFid = {};
  const teamsTab = almReadAlmTab("Almanac_Teams");
  teamsTab.rows.forEach(function (row) {
    const g = almCell(row, teamsTab.idx);
    if (Number(g(["Year"])) !== year) return;
    const fid = almNormalizeId(g(["FID", "FranchiseID"]));
    if (!fid) return;
    const ab = String(g(["Abbr", "Abbreviation"]) || "").trim().toUpperCase();
    const nm = String(g(["TeamName", "School", "Name"]) || "").trim().toLowerCase();
    if (ab && !abbrToFid[ab]) abbrToFid[ab] = fid;
    if (nm && !nameToFid[nm]) nameToFid[nm] = fid;
  });
  Object.keys(franchises).forEach(function (fid) {
    const m = franchises[fid] || {};
    const ab = String(m.abbr || "").trim().toUpperCase(), nm = String(m.name || "").trim().toLowerCase();
    if (ab && !abbrToFid[ab]) abbrToFid[ab] = fid;
    if (nm && !nameToFid[nm]) nameToFid[nm] = fid;
  });

  const playerInfo = almReadPlayerDatabase(ss);   // name(norm) -> { pos, photo } (fallback image)
  const mflByName = almReadNameToMflId();         // name(norm) -> { mflId, pos } (MAIN workbook)

  // Locate the Graduating / Early-Declare PLAYER columns by header (positions drift year to
  // year). Require "Player" so we don't grab the "Graduating/Early Declare Draft Capital"
  // numeric columns that share the same prefix.
  const hdrKeys = Object.keys(legend.idx);
  const gradKey = hdrKeys.filter(function (k) { return /graduat/i.test(k) && /player/i.test(k); })[0];
  const earlyKey = hdrKeys.filter(function (k) { return /declare/i.test(k) && /player/i.test(k); })[0];
  if (!gradKey && !earlyKey) throw new Error("No 'Graduating Players'/'Early Declare Player' columns on the " +
    year + " School Legend tab (2021 has only a numeric Draft Capital total — no per-player list).");

  const draftRows = [];
  let unresolved = 0;
  legend.rows.forEach(function (row) {
    const g = almCell(row, legend.idx);
    const school = String(g(["School"]) || "").trim();
    const abbr = String(g(["Abbreviation", "Abbr"]) || "").trim().toUpperCase();
    if (!school && !abbr) return;
    const fid = (abbr && abbrToFid[abbr]) || (school && nameToFid[school.toLowerCase()]) || "";
    if (!fid) { unresolved++; return; }
    [gradKey, earlyKey].forEach(function (key) {
      if (!key) return;
      String(g([key]) || "").split(/\r?\n/).forEach(function (entry) {
        entry = entry.trim();
        if (!entry) return;
        // "Player Name (2)" or "Player Name (2nd)" -> player + round digit.
        const m = entry.match(/^(.+?)\s*\((\d+)\s*(?:st|nd|rd|th)?\)\s*$/i);
        if (!m) return;
        const player = m[1].trim(), round = Number(m[2]);
        if (!player || !round) return;
        const key = almNormName(player);
        const mfl = mflByName[key] || {}, pdb = playerInfo[key] || {};
        // MFL player ID -> the standard MFL headshot on the home page (consistent with current
        // years). Position from the MFL-side record, else the Player Database. No external
        // image: an unmatched player gets no photo (a wrong image is worse than none).
        const mflId = mfl.mflId || "";
        const pos = mfl.pos || pdb.pos || "";
        draftRows.push([year, round, 0, player, pos, fid, school, "", mflId, "", src]);
      });
    });
  });

  almUpsert("Almanac_Draft", draftRows, year, src);
  rebuildAlmanacIndex();
  clearAlmanacCache();
  const withPos = draftRows.filter(function (r) { return r[4]; }).length;
  const withMfl = draftRows.filter(function (r) { return r[8]; }).length;
  Logger.log("Legacy draft " + year + " (" + src + "): " + draftRows.length + " picks (" + withPos +
    " with position, " + withMfl + " with MFL ID)" +
    (unresolved ? ", " + unresolved + " schools unresolved" : "") + ".");
}

/**
 * Build a player-name -> { mflId, pos } map from the MAIN workbook so legacy draft picks
 * (which carry only a name) can resolve an MFL player ID -> an MFL headshot on the home page.
 * Reads RookieLedger (historical rookie list; the drafted players were all rookies once) and
 * PlayerCopies (the live copy roster) and unions them, keyed by normalized name.
 */
function almReadNameToMflId() {
  const map = {};
  const add = function (tabName) {
    const t = almReadMainTab(tabName);
    t.rows.forEach(function (row) {
      const g = almCell(row, t.idx);
      const name = String(g(["PlayerName", "Player", "Name"]) || "").trim();
      const mflId = String(g(["MFL_Player_ID", "MFLID", "MFL Player ID", "MFLPlayerID", "PlayerID"]) || "").trim();
      if (!name || !mflId) return;
      const k = almNormName(name);
      if (!map[k]) map[k] = { mflId: mflId, pos: String(g(["Position", "Pos"]) || "").trim() };
      else if (!map[k].pos) map[k].pos = String(g(["Position", "Pos"]) || "").trim();
    });
  };
  add(ALM_CONFIG.mainSheets.rookieLedger);   // historical rookies (best coverage of draftees)
  add(ALM_CONFIG.mainSheets.playerCopies);   // live copy roster (supplement)
  return map;
}

/** Read the "School Legend" tab, locating the header row by its School + Abbreviation cells. */
function almReadSchoolLegendTab(ss) {
  const sheet = ss.getSheetByName("School Legend");
  if (!sheet || sheet.getLastRow() < 2) return null;
  const data = sheet.getDataRange().getValues();
  let hr = -1;
  for (let i = 0; i < Math.min(5, data.length); i++) {
    const r = data[i].map(String);
    if (r.indexOf("School") >= 0 && r.indexOf("Abbreviation") >= 0) { hr = i; break; }
  }
  if (hr < 0) hr = 0;
  return { idx: almHeaderIndexMap(data[hr].map(String)), rows: data.slice(hr + 1) };
}

/** Read the "Player Database" tab into name(lower) -> { pos, photo(protocol-relative) }. */
function almReadPlayerDatabase(ss) {
  const map = {};
  const sheet = ss.getSheetByName("Player Database");
  if (!sheet || sheet.getLastRow() < 2) return map;
  const data = sheet.getDataRange().getValues();
  const idx = almHeaderIndexMap(data[0].map(String));
  data.slice(1).forEach(function (row) {
    const g = almCell(row, idx);
    const name = String(g(["Player", "PlayerName", "Name"]) || "").trim();
    if (!name) return;
    const pos = String(g(["Position", "Pos"]) || "").trim();
    let img = String(g(["ID", "Image", "Photo", "URL", "Headshot"]) || "").trim();
    img = /^https?:\/\//i.test(img) ? almImgurDirect(img) : "";   // only accept real image URLs
    const k = almNormName(name);
    if (!map[k]) map[k] = { pos: pos, photo: img };
  });
  return map;
}

/**
 * Canonical player-name key for joining across tabs. ORDER-INDEPENDENT: MFL stores names
 * "Last, First" (RookieLedger/PlayerCopies) while the School Legend uses "First Last", so we
 * lowercase, drop punctuation (comma -> space) + Jr/Sr/III suffixes, then SORT the tokens —
 * "Pollard, Tony" and "Tony Pollard" both canonicalize to "pollard tony".
 */
function almNormName(s) {
  return String(s || "").toLowerCase()
    .replace(/[.'`]/g, "")   // drop . ' ` (Ja'Marr -> jamarr, J.K. -> jk)
    .replace(/,/g, " ")      // comma -> space (split "Last, First" into tokens)
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, " ")
    .split(/\s+/).filter(Boolean)
    .sort()
    .join(" ");
}

/** Print what's currently imported (reads the Almanac_Index tab) — a quick sanity check. */
function showAlmanacStatus() {
  rebuildAlmanacIndex();
  const t = almReadAlmTab("Almanac_Index");
  if (!t.rows.length) { Logger.log("Almanac_Index is empty — nothing imported yet."); return; }
  Logger.log("Year | Source | Teams | Games | Champion | Honors | Draft | Bonus");
  t.rows.forEach(function (r) {
    const g = almCell(r, t.idx);
    Logger.log([g(["Year"]), g(["Source"]), g(["Teams"]), g(["Games"]), g(["Champion"]),
      g(["Honors"]), g(["Draft"]), g(["Bonus"])].join(" | "));
  });
}

// ============================================================================
// WORKBOOK IMPORTER (reads MAIN workbook by ID)
// ============================================================================

function importSeasonFromWorkbook(year) {
  year = Number(year);
  const franchises = almReadFranchiseLookup();
  const abbrName = function (fid) {
    const m = franchises[fid] || {};
    return { abbr: m.abbr || fid, name: m.name || fid, conf: m.conf || "", division: m.division || "", owner: m.owner || "" };
  };
  const regWeeks = ALM_CONFIG.getRegularSeasonWeeks(year);

  // ---- Games + overall record from ScheduleResults ----
  const sr = almReadMainTab("ScheduleResults");
  const gameRows = [], standAgg = {};
  sr.rows.forEach(function (row) {
    const g = almCell(row, sr.idx);
    if (Number(g(["Year"])) !== year) return;
    const fid = almNormalizeId(g(["FranchiseID"]));
    const opp = almNormalizeId(g(["OpponentID"]));
    const res = String(g(["GameResult"]) || "").trim().toUpperCase();
    const week = Number(g(["Week"]));
    const my = almNumOrZero(g(["TeamScore"])), ov = almNumOrZero(g(["OpponentScore"]));
    const hasScore = my > 0 || ov > 0;
    if (!fid) return;
    if ((res === "W" || res === "L" || res === "T") && hasScore && opp) {
      const a = standAgg[fid] || (standAgg[fid] = { W: 0, L: 0, PF: 0, PA: 0 });
      if (res === "W") a.W++; else if (res === "L") a.L++;
      a.PF += my; a.PA += ov;
    }
    if (res === "W" && hasScore && opp) {
      const ownRank = almNumOrZero(g(["SeasonRank"])), oppRank = almNumOrZero(g(["OpponentRank"]));
      const tags = [];
      if (ownRank > 0 && ownRank <= 25 && oppRank > 0 && oppRank <= 25) tags.push("T25");
      if (almBool(g(["IsGameOfTheWeek"]))) tags.push("GD");
      // Round by week (ScheduleResults has no explicit round flag): regular season,
      // then CCG week, then generic POST. Refine POST -> QF/SF/FINAL/BOWL by hand.
      const round = week <= regWeeks ? "REG" : (week === regWeeks + 1 ? "CCG" : "POST");
      gameRows.push([year, week, round, fid, abbrName(fid).abbr, almRound1(my), opp, abbrName(opp).abbr, almRound1(ov), tags.join(","), "CURRENT"]);
    }
  });

  // ---- Conference record + national rank from ConferenceStandings ----
  const cs = almReadMainTab(ALM_CONFIG.mainSheets.conferenceStandings);
  const confRec = {}, csLatestWeek = {};
  cs.rows.forEach(function (row) {
    const g = almCell(row, cs.idx);
    if (Number(g(["Year"])) !== year) return;
    const fid = almNormalizeId(g(["FranchiseID"]));
    const wk = almNumOrZero(g(["AsOfWeek"]));
    if (!fid) return;
    if (csLatestWeek[fid] == null || wk >= csLatestWeek[fid]) {
      csLatestWeek[fid] = wk;
      confRec[fid] = {
        cw: almNumOrZero(g(["ConfWins"])), cl: almNumOrZero(g(["ConfLosses"])),
        rank: almNumOrZero(g(["NationalRank"])), conf: String(g(["Conference"]) || ""),
        division: String(g(["Division", "Div"]) || ""), name: String(g(["TeamName"]) || "")
      };
    }
  });

  // ---- Playoff results -> Result / TitleScore ----
  const result = {};
  const playoffGames = gameRows.filter(function (r) { return Number(r[1]) > regWeeks; });
  playoffGames.forEach(function (r) {
    if (!result[r[2]]) result[r[2]] = { result: "PLAYOFF" };
    if (!result[r[5]]) result[r[5]] = { result: "PLAYOFF" };
  });
  if (playoffGames.length) {
    const finalWeek = playoffGames.reduce(function (m, r) { return Math.max(m, Number(r[1])); }, 0);
    const finals = playoffGames.filter(function (r) { return Number(r[1]) === finalWeek; });
    const titleGame = finals.length ? finals[finals.length - 1] : null;
    if (titleGame) {
      result[titleGame[2]] = { result: "CHAMP", titleScore: almRound1(titleGame[4]) + " — " + almRound1(titleGame[7]), titleOpp: titleGame[5] };
      result[titleGame[5]] = { result: "RUNNERUP", titleOpp: titleGame[2] };
    }
  }

  // ---- Almanac_Seasons rows (+ per-year team identity for Almanac_Teams) ----
  const seasonRows = [], teamRows = [], now = new Date();
  const fids = Object.keys(standAgg).concat(Object.keys(confRec)).filter(function (v, i, arr) { return arr.indexOf(v) === i; });
  fids.forEach(function (fid) {
    const a = standAgg[fid] || { W: 0, L: 0, PF: 0, PA: 0 }, c = confRec[fid] || {}, meta = abbrName(fid), r = result[fid] || {};
    const fm = franchises[fid] || {};
    // Div record / div-champ are not tracked in the main workbook's tabs; they
    // come from the old season sheets (legacy importer). Blank here.
    seasonRows.push([year, fid, c.name || meta.name, meta.abbr, c.conf || meta.conf, c.division || meta.division,
      meta.owner, a.W, a.L, c.cw || 0, c.cl || 0, "", "", almRound1(a.PF), almRound1(a.PA), c.rank || 0,
      r.result || "—", "", r.titleScore || "", r.titleOpp || "", "CURRENT", now]);
    // Per-year identity snapshot (TeamName + Logo + Square Logo tied to the FID for this year).
    teamRows.push([year, fid, c.name || meta.name, meta.abbr, c.conf || meta.conf, c.division || meta.division,
      almImgurDirect(fm.logo || ""), almImgurDirect(fm.squareLogo || ""), fm.bg || "", fm.fg || "", "CURRENT"]);
  });

  // ---- Honors (Awards tab) ----
  // The Awards tab lists RANKED candidates for the national awards (Heisman, the
  // National_QB/RB/WR-TE position awards) and for Coach of the Year — only Rank 1 is
  // the actual winner, so keep just that. All-conference rows (AllConf_<conf>_<tier>)
  // are the real 1st/2nd/3rd-team members, so keep them all.
  const aw = almReadMainTab(ALM_CONFIG.mainSheets.awards);
  const honorRows = [];
  aw.rows.forEach(function (row) {
    const g = almCell(row, aw.idx);
    if (Number(g(["Year"])) !== year) return;
    const awardType = String(g(["AwardType", "Award"]) || "");
    const rank = almNumOrZero(g(["Rank"]));
    const isRanked = /^heisman$/i.test(awardType) || /^national[_ ]/i.test(awardType) ||
      /coach\s*of\s*(the\s*)?year/i.test(awardType.replace(/_/g, " "));
    if (isRanked && rank && rank !== 1) return;   // national award / COTY: winner only
    const fid = almNormalizeId(g(["FranchiseID"])), meta = abbrName(fid);
    const mflId = String(g(["MFL_Player_ID", "MFLID", "MFL ID", "MFLPlayerID"]) || "").trim();
    honorRows.push([year, awardType, String(g(["Conference"]) || ""), String(g(["PlayerName"]) || ""),
      String(g(["Position"]) || ""), fid, meta.name, String(g(["StarterPoints"]) || ""), mflId, "CURRENT"]);
  });

  // ---- Draft (TheoreticalDraft tab) ----
  const td = almReadMainTab(ALM_CONFIG.mainSheets.theoreticalDraft);
  const draftRows = [];
  td.rows.forEach(function (row) {
    const g = almCell(row, td.idx);
    if (Number(g(["Year"])) !== year) return;
    const round = almNumOrZero(g(["DraftRound"]));
    if (!round) return;
    const fid = almNormalizeId(g(["FranchiseID"])), meta = abbrName(fid);
    // TheoreticalDraft's PlayerID column is the MFL player ID (RookieLedger row[0]); carry
    // it so the feed can build the player's headshot URL for the Draft Picks tab.
    const mflId = String(g(["PlayerID", "MFL_Player_ID", "MFLID", "MFLPlayerID"]) || "").trim();
    draftRows.push([year, round, 0, String(g(["PlayerName"]) || ""), String(g(["Position"]) || ""), fid, meta.name, "", mflId, "", "CURRENT"]);
  });

  // ---- Bonus (RecruitingDollars tab) ----
  const rd = almReadMainTab(ALM_CONFIG.mainSheets.recruitingDollars);
  const bonusRows = [];
  rd.rows.forEach(function (row) {
    const g = almCell(row, rd.idx);
    if (Number(g(["Year"])) !== year) return;
    const fid = almNormalizeId(g(["FranchiseID"]));
    if (!fid || fid === "000") return;
    const meta = abbrName(fid), num = function (keys) { return almNumOrZero(g(keys)); };
    const winsRD = num(["RegSeasonDollars"]) + num(["PostseasonDollars"]);
    const awardsRD = num(["NationalPositionDollars"]) + num(["HeismanDollars"]) + num(["CoachOfYearDollars"]) +
      num(["FirstTeamDollars"]) + num(["SecondTeamDollars"]) + num(["ThirdTeamDollars"]);
    const rivalryRD = num(["WagerNet"]), gamedayRD = num(["GameOfWeekDollars"]) + num(["GamedayDollars"]);
    const draftRD = num(["DraftBonusDollars"]), postRD = num(["PostseasonDollars"]);
    const totalRec = num(["TotalBonusDollars"]) || (winsRD + awardsRD + rivalryRD + gamedayRD + draftRD);
    bonusRows.push([year, fid, meta.name, winsRD, rivalryRD, gamedayRD, 0, awardsRD, draftRD, postRD, totalRec,
      num(["DivPayout"]), num(["ConfPayout"]), num(["RankingPayout", "RankPayout"]), num(["Payout", "TotalPayout"]), "CURRENT"]);
  });

  const src = "CURRENT";
  almUpsert("Almanac_Teams", teamRows, year, src);
  almUpsert("Almanac_Seasons", seasonRows, year, src);
  almUpsert("Almanac_Honors", honorRows, year, src);
  almUpsert("Almanac_Draft", draftRows, year, src);
  almUpsert("Almanac_Bonus", bonusRows, year, src);
  almUpsert("Almanac_Games", gameRows, year, src);

  Logger.log("Workbook import " + year + ": " + seasonRows.length + " teams, " + gameRows.length + " games, " +
    honorRows.length + " honors, " + draftRows.length + " draft, " + bonusRows.length + " bonus.");
}

// ============================================================================
// LEGACY IMPORTER
// ============================================================================

const LEGACY_PROFILES = {
  A: {
    years: [2021, 2022, 2023], standingsTab: "Summary", payoutTab: "BuyinPayout",
    standings: { fid: "Franchise ID", school: "School", abbr: "Abbreviation", conf: "Conference",
      division: "Division", coach: "Coach", logo: "Logo ID", wins: "Wins", losses: "Losses", confWins: "Conf. Wins",
      confLosses: "Conf. Losses", divWins: "Div. Wins", divLosses: "Div. Losses", pf: "PF", rank: "Ranking" },
    payout: { fid: "Franchise ID", rivalry: null, gameday: "GOTW RD", wins: "Wins RD", awards: "Awards RD",
      draft: "Draft Prestige RD", divPayout: "Div Payout", confPayout: "Conf Payout", rankPayout: "Ranking Payout", total: "Payout" }
  },
  B: {
    years: [2024, 2025], standingsTab: "Summary", payoutTab: "Summary",
    standings: { fid: "Franchise ID", school: "School", abbr: "Abbreviation", conf: "Conference",
      division: "Division", coach: "Coach", logo: "Logo ID", wins: "Wins", losses: "Losses", confWins: "Conf. Wins", confLosses: "Conf. Losses", pf: "PF",
      rank: "Current Week Ranking", divChampFlag: "Div Champ", confChamp: "Conf Champ", playoff: "Playoff Team", playoffWin: "Playoff Win" },
    payout: { fid: "Franchise ID", rivalry: "Rivalry $", gameday: "College Gameday $", wins: "Wins $",
      awards: "Player Awards $", draft: "Draft Capital $", divPayout: "Div. Champ Payout",
      confPayout: "Conf. Champ Payout", rankPayout: "Ranking Payout", total: "Payout" }
  }
};

function almProfileFor(year) {
  year = Number(year);
  if (LEGACY_PROFILES.A.years.indexOf(year) >= 0) return LEGACY_PROFILES.A;
  if (LEGACY_PROFILES.B.years.indexOf(year) >= 0) return LEGACY_PROFILES.B;
  return null;
}

function importLegacySeason(year, sourceSpreadsheetId) {
  ensureAlmanacTabs();
  year = Number(year);
  const profile = almProfileFor(year);
  if (!profile) throw new Error("No legacy profile for year " + year);
  if (!sourceSpreadsheetId) throw new Error("Pass the source Google Sheet ID for " + year);

  const ss = SpreadsheetApp.openById(sourceSpreadsheetId);
  const stand = almReadLegacyTab(ss, profile.standingsTab);
  if (!stand) throw new Error("Standings tab '" + profile.standingsTab + "' not found in source sheet");

  const franchises = almReadFranchiseLookup();
  const src = "LEGACY:" + year, now = new Date();

  const S = profile.standings;
  const seasonRows = [], teamRows = [];
  stand.rows.forEach(function (row) {
    const g = almCell(row, stand.idx);
    const fid = almNormalizeId(g([S.fid]));
    if (!fid || fid === "000") return;
    const fm = franchises[fid] || {};
    const school = String(g([S.school]) || "");
    const abbr = String(g([S.abbr]) || fm.abbr || fid);
    const conf = String(g([S.conf]) || "");
    const division = String(g([S.division]) || "");
    // Era-accurate logo from THIS old sheet's Logo ID column (falls back to live).
    const logo = (S.logo && String(g([S.logo]) || "").trim()) || fm.logo || "";
    const rank = almNumOrZero(g([S.rank]));
    let result = "—";
    if (S.confChamp && almBool(g([S.confChamp]))) result = "CCG";
    if (S.playoff && almBool(g([S.playoff]))) result = "PLAYOFF";
    if (S.playoffWin && almNumOrZero(g([S.playoffWin])) > 0) result = "PLAYOFF";
    if (!S.confChamp && rank === 1) result = "CHAMP"; // Era A: derive champ from final rank
    const divChamp = S.divChampFlag && almBool(g([S.divChampFlag])) ? "TRUE" : "";
    seasonRows.push([year, fid, school, abbr, conf, division, String(g([S.coach]) || ""),
      almNumOrZero(g([S.wins])), almNumOrZero(g([S.losses])),
      almNumOrZero(g([S.confWins])), almNumOrZero(g([S.confLosses])),
      S.divWins ? almNumOrZero(g([S.divWins])) : "", S.divLosses ? almNumOrZero(g([S.divLosses])) : "",
      almRound1(almNumOrZero(g([S.pf]))), 0, rank, result, divChamp, "", "", src, now]);
    teamRows.push([year, fid, school, abbr, conf, division, almImgurDirect(logo), almImgurDirect(fm.squareLogo || ""), fm.bg || "", fm.fg || "", src]);
  });

  const payTab = profile.payoutTab === profile.standingsTab ? stand : almReadLegacyTab(ss, profile.payoutTab);
  const bonusRows = [];
  if (payTab) {
    payTab.rows.forEach(function (row) {
      const g = almCell(row, payTab.idx);
      const fid = almNormalizeId(g([profile.payout.fid]));
      if (!fid || fid === "000") return;
      const n = function (key) { return key ? almNumOrZero(g([key])) : 0; };
      bonusRows.push([year, fid, String(g([profile.standings.school]) || ""), n(profile.payout.wins), n(profile.payout.rivalry),
        n(profile.payout.gameday), 0, n(profile.payout.awards), n(profile.payout.draft), 0, 0,
        n(profile.payout.divPayout), n(profile.payout.confPayout), n(profile.payout.rankPayout), n(profile.payout.total), src]);
    });
  }

  // ---- Games from the old sheet's "Season Tracker" / "Weekly Results Calculator" ----
  // name/abbr -> FID from the old sheet's Summary (era-accurate) + FranchiseLookup,
  // used to resolve opponents in the WRC layout (which carries only school names).
  const legacyNameToFid = {}, legacyAbbrToFid = {};
  stand.rows.forEach(function (row) {
    const g = almCell(row, stand.idx);
    const fid = almNormalizeId(g([S.fid]));
    if (!fid || fid === "000") return;
    const nm = String(g([S.school]) || "").trim().toLowerCase();
    const ab = String(g([S.abbr]) || "").trim().toUpperCase();
    if (nm && !legacyNameToFid[nm]) legacyNameToFid[nm] = fid;
    if (ab && !legacyAbbrToFid[ab]) legacyAbbrToFid[ab] = fid;
  });
  Object.keys(franchises).forEach(function (fid) {
    const m = franchises[fid] || {};
    const nm = String(m.name || "").trim().toLowerCase(), ab = String(m.abbr || "").trim().toUpperCase();
    if (nm && !legacyNameToFid[nm]) legacyNameToFid[nm] = fid;
    if (ab && !legacyAbbrToFid[ab]) legacyAbbrToFid[ab] = fid;
  });
  const tracker = almReadTrackerTab(ss);
  const gameRows = tracker ? almBuildLegacyGames(tracker, year, legacyNameToFid, legacyAbbrToFid, franchises, src) : [];

  almUpsert("Almanac_Teams", teamRows, year, src);
  almUpsert("Almanac_Seasons", seasonRows, year, src);
  almUpsert("Almanac_Bonus", bonusRows, year, src);
  almUpsert("Almanac_Games", gameRows, year, src);
  rebuildAlmanacIndex();
  clearAlmanacCache();
  const gnote = tracker
    ? (gameRows.length + " games from '" + tracker.name + "'")
    : "0 games (no Season Tracker / Weekly Results Calculator tab found)";
  Logger.log("Legacy import " + year + " (" + src + "): " + seasonRows.length + " teams, " + bonusRows.length +
    " bonus, " + gnote + ". Honors/Draft for " + year + " come from importSeasonFromWorkbook(" + year + ").");
}

/**
 * Read the old sheet's game log. TWO layouts:
 *   "Season Tracker" (2023-2025): one row per team per week, with "Opponent School" +
 *     "Score"/"Opp. Score" (materialized values in the live sheet).
 *   "Weekly Results Calculator" (2021-2022): one row per team per week with NO opponent
 *     column — each GAME is two consecutive "Place" rows (Place p odd plays Place p+1),
 *     columns Week/Place/School/Score/Winner/Loser. It is a spilled ARRAYFORMULA fed by
 *     the MFL API, so it only yields values on the LIVE Google Sheet (an exported copy
 *     caches #N/A). Header row auto-located. Returns { name, idx, rows } or null.
 */
function almReadTrackerTab(ss) {
  const names = ["Season Tracker", "Weekly Results Calculator"];
  for (let i = 0; i < names.length; i++) {
    const sheet = ss.getSheetByName(names[i]);
    if (!sheet || sheet.getLastRow() < 2) continue;
    const data = sheet.getDataRange().getValues();
    let headerRow = -1;
    for (let r = 0; r < Math.min(6, data.length); r++) {
      const hr = data[r].map(String);
      const hasTracker = hr.indexOf("Opponent School") >= 0 || (hr.indexOf("School #") >= 0 && hr.indexOf("Score") >= 0);
      const hasWRC = hr.indexOf("Score") >= 0 && hr.indexOf("School") >= 0 &&
        (hr.indexOf("Winner") >= 0 || hr.indexOf("Place") >= 0);
      if (hasTracker || hasWRC) { headerRow = r; break; }
    }
    if (headerRow < 0) continue;
    return { name: names[i], idx: almHeaderIndexMap(data[headerRow].map(String)), rows: data.slice(headerRow + 1) };
  }
  return null;
}

/** Dispatch a tracker tab to the matching game parser (Season Tracker vs WRC pairs). */
function almBuildLegacyGames(tracker, year, nameToFid, abbrToFid, franchises, src) {
  if (tracker.idx["Opponent School"] != null) return almBuildGamesFromTracker(tracker, year, franchises, src);
  return almBuildGamesFromWRC(tracker, year, nameToFid, abbrToFid, franchises, src);
}

/**
 * Parse the "Weekly Results Calculator" layout into deduped Almanac_Games rows. Each
 * game is TWO consecutive "Place" rows (p odd + p+1): same game, one row per team, with
 * that team's School + Score + Week. Pairs are resolved by the Place column (robust to
 * ordering / blank rows), opponents by the school->FID map. Winner = higher score; Round
 * classified by week (REG / CCG / POST). Non-league / unresolved pairs and byes skipped.
 * NOTE: derived from the WRC formulas (unverifiable from exported copies, which are blank)
 * — run against the LIVE old sheet and sanity-check the game count (~50 games/week).
 */
function almBuildGamesFromWRC(wrc, year, nameToFid, abbrToFid, franchises, src) {
  const regWeeks = ALM_CONFIG.getRegularSeasonWeeks(year);
  const abbrOf = function (fid) { return (franchises[fid] || {}).abbr || fid; };
  const fidOf = function (g) {
    const ab = String(g(["Abbreviation", "Abbr"]) || "").trim().toUpperCase();
    const nm = String(g(["School", "School Name", "TeamName"]) || "").trim().toLowerCase();
    return (ab && abbrToFid[ab]) || (nm && nameToFid[nm]) || "";
  };
  // Index each team-week row by its Place number, then pair (odd, odd+1).
  const byPlace = {};
  wrc.rows.forEach(function (row) {
    const g = almCell(row, wrc.idx);
    const place = Number(g(["Place", "#", "Index"]));
    if (!place) return;
    byPlace[place] = { week: Number(g(["Week"])), score: almNumOrZero(g(["Score"])), fid: fidOf(g) };
  });
  const rows = [];
  Object.keys(byPlace).map(Number).filter(function (p) { return p % 2 === 1; }).sort(function (a, b) { return a - b; })
    .forEach(function (p) {
      const A = byPlace[p], B = byPlace[p + 1];
      if (!A || !B) return;
      const week = A.week || B.week;
      if (!week || week < 1) return;
      if (A.score <= 0 && B.score <= 0) return;      // unplayed / bye
      if (!A.fid || !B.fid || A.fid === B.fid) return;  // unresolved / self
      let w, ws, l, ls;
      if (A.score >= B.score) { w = A.fid; ws = A.score; l = B.fid; ls = B.score; }
      else { w = B.fid; ws = B.score; l = A.fid; ls = A.score; }
      const round = week <= regWeeks ? "REG" : (week === regWeeks + 1 ? "CCG" : "POST");
      rows.push([year, week, round, w, abbrOf(w), almRound1(ws), l, abbrOf(l), almRound1(ls), "", src]);
    });
  return rows;
}

/**
 * Turn a Season-Tracker-style tab (one row per team per week, with Score + Opp. Score)
 * into deduped Almanac_Games rows (one per game, winner's perspective). Opponent FID
 * is resolved from the tab's own School->School# map (era-accurate), falling back to
 * FranchiseLookup; non-league opponents (not a 1-100 franchise) are skipped since they
 * are not head-to-head. Round is classified by week (REG / CCG / POST) like the
 * workbook importer — refine POST -> QF/SF/FINAL/BOWL by hand afterward if desired.
 */
function almBuildGamesFromTracker(tracker, year, franchises, src) {
  const regWeeks = ALM_CONFIG.getRegularSeasonWeeks(year);
  const FID_KEYS = ["School #", "School#", "Franchise ID", "FranchiseID"];
  const NAME_KEYS = ["School", "School Name", "TeamName"];
  const ABBR_KEYS = ["School Abbreviation", "Abbreviation", "Abbr"];

  // name/abbr -> fid, built from the tracker itself first (matches that season's names).
  const nameToFid = {}, abbrToFid = {};
  tracker.rows.forEach(function (row) {
    const g = almCell(row, tracker.idx);
    const fid = almNormalizeId(g(FID_KEYS));
    if (!fid) return;
    const nm = String(g(NAME_KEYS) || "").trim().toLowerCase();
    const ab = String(g(ABBR_KEYS) || "").trim().toUpperCase();
    if (nm && !nameToFid[nm]) nameToFid[nm] = fid;
    if (ab && !abbrToFid[ab]) abbrToFid[ab] = fid;
  });
  Object.keys(franchises).forEach(function (fid) {
    const m = franchises[fid] || {};
    const nm = String(m.name || "").trim().toLowerCase(), ab = String(m.abbr || "").trim().toUpperCase();
    if (nm && !nameToFid[nm]) nameToFid[nm] = fid;
    if (ab && !abbrToFid[ab]) abbrToFid[ab] = fid;
  });
  const abbrOf = function (fid) { return (franchises[fid] || {}).abbr || fid; };

  const rows = [];
  tracker.rows.forEach(function (row) {
    const g = almCell(row, tracker.idx);
    const week = Number(g(["Week"]));
    if (!week || week < 1) return;
    const teamFid = almNormalizeId(g(FID_KEYS));
    if (!teamFid) return;
    const myScore = almNumOrZero(g(["Score"]));
    const oppScore = almNumOrZero(g(["Opp. Score", "Opponent Score", "Opp Score"]));
    if (myScore <= 0 && oppScore <= 0) return;   // unplayed / bye week
    const oppAbbr = String(g(["Opponent Abbreviation", "Opponent Abbr", "Opp Abbreviation"]) || "").trim().toUpperCase();
    const oppName = String(g(["Opponent School", "Opponent", "Opponent Name"]) || "").trim().toLowerCase();
    const oppFid = (oppAbbr && abbrToFid[oppAbbr]) || (oppName && nameToFid[oppName]) || "";
    if (!oppFid || oppFid === teamFid) return;    // non-league / unresolved opponent -> not an H2H game
    // Emit each game once: the winner's row; ties by the lower FID.
    const win = myScore > oppScore, tieKeep = myScore === oppScore && Number(teamFid) < Number(oppFid);
    if (!win && !tieKeep) return;
    const round = week <= regWeeks ? "REG" : (week === regWeeks + 1 ? "CCG" : "POST");
    rows.push([year, week, round, teamFid, abbrOf(teamFid), almRound1(myScore), oppFid, abbrOf(oppFid), almRound1(oppScore), "", src]);
  });
  return rows;
}

// ============================================================================
// INDEX
// ============================================================================

function rebuildAlmanacIndex() {
  const count = {};
  const bump = function (tab, field) {
    const t = almReadAlmTab(tab);
    t.rows.forEach(function (row) {
      const g = almCell(row, t.idx);
      const year = Number(g(["Year"]));
      const source = String(g(["Source"]) || "CURRENT");
      if (!year) return;
      const key = year + "|" + source;
      const c = count[key] || (count[key] = { teams: 0, games: 0, honors: 0, draft: 0, bonus: 0, champion: "" });
      c[field]++;
      if (field === "teams" && String(g(["Result"]) || "").toUpperCase() === "CHAMP") c.champion = String(g(["Abbr"]) || g(["FID"]) || "");
    });
  };
  bump("Almanac_Seasons", "teams"); bump("Almanac_Games", "games"); bump("Almanac_Honors", "honors");
  bump("Almanac_Draft", "draft"); bump("Almanac_Bonus", "bonus");

  const rows = Object.keys(count).sort().map(function (key) {
    const p = key.split("|"), c = count[key];
    return [Number(p[0]), p[1], c.teams, c.games, c.champion || "—", c.honors ? "✓" : "✗", c.draft ? "✓" : "✗", c.bonus ? "✓" : "✗", new Date()];
  });
  const sheet = almSS().getSheetByName("Almanac_Index");
  if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, ALM_HEADERS["Almanac_Index"].length).clearContent();
  if (rows.length) sheet.getRange(2, 1, rows.length, ALM_HEADERS["Almanac_Index"].length).setValues(rows);
}

// ============================================================================
// HELPERS
// ============================================================================

/** Upsert: delete existing (year, source) rows in an Almanac_* tab, then append. */
function almUpsert(tabName, rows, year, source) {
  const sheet = almSS().getSheetByName(tabName);
  if (!sheet) throw new Error("Tab not found: " + tabName + " (run ensureAlmanacTabs first)");
  const headers = ALM_HEADERS[tabName];
  const yearCol = headers.indexOf("Year"), srcCol = headers.indexOf("Source");
  if (sheet.getLastRow() > 1 && yearCol >= 0 && srcCol >= 0) {
    const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues();
    const keep = data.filter(function (r) { return !(Number(r[yearCol]) === Number(year) && String(r[srcCol]) === String(source)); });
    sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).clearContent();
    if (keep.length) sheet.getRange(2, 1, keep.length, headers.length).setValues(keep);
  }
  if (rows && rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, headers.length).setValues(rows);
}

/** Read a MAIN-workbook tab into { idx, rows }. */
function almReadMainTab(name) {
  const sheet = almMainSS().getSheetByName(name);
  if (!sheet || sheet.getLastRow() < 2) return { idx: {}, rows: [] };
  const data = sheet.getDataRange().getValues();
  return { idx: almHeaderIndexMap(data[0].map(String)), rows: data.slice(1) };
}

/** Distinct years in a MAIN-workbook sheet's Year column. */
function almYearsInMain(name) {
  const t = almReadMainTab(name), years = {};
  t.rows.forEach(function (row) { const y = Number(almCell(row, t.idx)(["Year"])); if (y) years[y] = true; });
  return Object.keys(years).map(Number);
}

/** Read a legacy source tab, locating the header row by the "Franchise ID" cell. */
function almReadLegacyTab(ss, name) {
  const sheet = ss.getSheetByName(name);
  if (!sheet || sheet.getLastRow() < 2) return null;
  const data = sheet.getDataRange().getValues();
  let headerRow = -1;
  for (let i = 0; i < Math.min(5, data.length); i++) {
    if (data[i].map(String).indexOf("Franchise ID") >= 0) { headerRow = i; break; }
  }
  if (headerRow < 0) headerRow = 0;
  return { idx: almHeaderIndexMap(data[headerRow].map(String)), rows: data.slice(headerRow + 1) };
}
