/**
 * LEAGUE ALMANAC — CONFIG & SHARED HELPERS (standalone project)
 *
 * This Apps Script project is bound to the SEPARATE "League Almanac" Google
 * Sheet (SpreadsheetApp.getActive() == the Almanac sheet, where the Almanac_*
 * tabs live). It reads the MAIN league workbook (source data) by ID.
 *
 * ONE-TIME SETUP: run setAlmanacMainSheetId("<MAIN_WORKBOOK_ID>") once (the ID
 * is the long token in the main workbook's URL). Stored as a script property.
 *
 * Because this is a separate project from apps_script/, it carries its own copy
 * of the small shared helpers (normalizeId, headerIndexMap, …) rather than
 * reusing PowerRankingsWebApp.gs.
 */

// Source tabs in the MAIN workbook + rule rates the almanac needs. Keep in sync
// with the main project's Config.gs if those ever change.
const ALM_CONFIG = {
  mainSheets: {
    franchiseLookup:      "FranchiseLookup",
    scheduleResults:      "ScheduleResults",
    conferenceStandings:  "ConferenceStandings",
    awards:               "Awards",
    theoreticalDraft:     "TheoreticalDraft",
    recruitingDollars:    "RecruitingDollars",
    rookieLedger:         "RookieLedger",
    playerCopies:         "PlayerCopies"
  },
  // Recruiting-$ / payout RULE rates (mirror main Config.gs getConfig().recruitingDollars).
  recruitingDollars: {
    regularSeasonWinValue: 1,
    gamedayValue: 1,
    heismanValue: 5,
    nationalPositionValue: 5,   // O'Brien / Walker / Biletnikoff
    firstTeamAllConfValue: 5,
    secondTeamAllConfValue: 4,
    thirdTeamAllConfValue: 3
  },
  // Regular-season weeks by year (2021-2023 had 13, 2024+ has 12).
  getRegularSeasonWeeks: function (year) {
    const y = Number(year);
    return (y >= 2021 && y <= 2023) ? 13 : 12;
  }
};

// ---- Main workbook accessor ------------------------------------------------

const ALM_MAIN_ID_PROP = "ALMANAC_MAIN_SHEET_ID";

// OPTIONAL hard-coded fallback: paste the MAIN league workbook ID here (the long
// token in its URL between /d/ and /edit). If set, it is used whenever the script
// property is missing — so the ID can never silently "disappear" across redeploys
// or project edits. The script property (if present) still takes precedence.
const ALM_MAIN_ID_FALLBACK = "";

/** Run once from the editor: set the MAIN league workbook ID this project reads. */
function setAlmanacMainSheetId(id) {
  if (!id) throw new Error("Pass the main workbook ID, e.g. setAlmanacMainSheetId('1AbC…')");
  PropertiesService.getScriptProperties().setProperty(ALM_MAIN_ID_PROP, String(id).trim());
  Logger.log("Almanac main-sheet ID set to: " + id);
}

function getAlmanacMainSheetId() {
  const props = PropertiesService.getScriptProperties();
  let id = props.getProperty(ALM_MAIN_ID_PROP);
  // Tolerate case/format variants of the key (script property keys are
  // case-sensitive, so "Almanac_Main_sheet_Id" != "ALMANAC_MAIN_SHEET_ID").
  if (!id) {
    const all = props.getProperties();
    const match = Object.keys(all).filter(function (k) {
      return k.replace(/[^a-z0-9]/gi, "").toLowerCase() === "almanacmainsheetid";
    })[0];
    if (match) id = all[match];
  }
  id = (id || ALM_MAIN_ID_FALLBACK || "").trim();
  // If someone pasted the full URL instead of the ID, extract the /d/<ID>/ token.
  const m = id.match(/\/d\/([a-zA-Z0-9_-]{20,})/);
  if (m) id = m[1];
  if (!id) throw new Error("Main workbook ID not set. Either set ALM_MAIN_ID_FALLBACK in AlmanacConfig.gs, or run setAlmanacMainSheetId('<MAIN_WORKBOOK_ID>') once.");
  return id;
}

/** The MAIN league workbook (source data). */
function almMainSS() {
  return SpreadsheetApp.openById(getAlmanacMainSheetId());
}

/** The Almanac sheet (this bound workbook, where Almanac_* tabs live). */
function almSS() {
  return SpreadsheetApp.getActive();
}

// ---- Shared low-level helpers (own copies; see header) ---------------------

function almNormalizeId(v) {
  if (v == null || v === "") return "";
  return String(Number(v) || v).padStart(3, "0").slice(-3);
}

function almHeaderIndexMap(headers) {
  const idx = {};
  headers.forEach(function (h, i) { idx[String(h).trim()] = i; });
  return idx;
}

function almNumOrZero(v) { const n = Number(v); return isNaN(n) ? 0 : n; }
function almRound1(n) { return Math.round(Number(n || 0) * 10) / 10; }

function almBool(v) {
  if (v === true) return true;
  if (v === false || v == null || v === "") return false;
  const s = String(v).trim().toUpperCase();
  return s === "TRUE" || s === "YES" || s === "1";
}

function almJsonResponse(body) {
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Normalize a logo URL: imgur gallery page -> direct CDN image, AND return it
 * PROTOCOL-RELATIVE ("//host/path"). The almanac's dc-runtime parses inline styles
 * by splitting on ':', which shatters "https:" inside background-image:url(...), so
 * a scheme-less URL is required for logos used in inline styles (conf filters, pills).
 * Browsers resolve "//" to the page protocol (https on MFL).
 */
function almImgurDirect(u) {
  u = String(u || "").trim();
  if (!u) return "";
  const m = u.match(/^https?:\/\/(?:www\.)?imgur\.com\/([A-Za-z0-9]+)(?:\.[A-Za-z0-9]+)?$/i);
  if (m) return "//i.imgur.com/" + m[1] + ".png";
  return u.replace(/^https?:/i, "");   // strip scheme -> protocol-relative
}

/** Read FranchiseLookup from the MAIN workbook: fid -> { name, abbr, conf, owner, bg, fg, logo }. */
function almReadFranchiseLookup() {
  const sheet = almMainSS().getSheetByName(ALM_CONFIG.mainSheets.franchiseLookup);
  if (!sheet || sheet.getLastRow() < 2) return {};
  const data = sheet.getDataRange().getValues();
  const idx = almHeaderIndexMap(data[0].map(String));
  const pick = function (row, cands) {
    for (let i = 0; i < cands.length; i++) {
      const k = cands[i];
      if (idx[k] != null && row[idx[k]] != null && String(row[idx[k]]).trim() !== "") return String(row[idx[k]]).trim();
    }
    return "";
  };
  const map = {};
  data.slice(1).forEach(function (row) {
    const rawId = row[idx["Franchise ID"]];
    if (rawId === "" || rawId == null) return;
    const fid = almNormalizeId(rawId);
    map[fid] = {
      name:  pick(row, ["Team Name", "TeamName", "Name"]),
      abbr:  pick(row, ["Abbreviation", "Abbr"]),
      conf:  pick(row, ["Conference"]),
      division: pick(row, ["Division", "Div"]),
      owner: pick(row, ["Owner", "Manager", "OwnerHandle"]),
      bg:    pick(row, ["Primary Color", "PrimaryColor", "BG"]),
      fg:    pick(row, ["Secondary Color", "SecondaryColor", "FG"]),
      logo:  pick(row, ["Franchise Logo", "Logo", "LogoURL", "Logo URL", "Logo ID"]),
      squareLogo: pick(row, ["Square Logo", "SquareLogo", "Team Logo", "TeamLogo", "Square Logo URL"])
    };
  });
  return map;
}

/** Latest Year present in a MAIN-workbook sheet's Year column (0 if none). */
function almDetectLatestYearInMain(sheetName) {
  const sheet = almMainSS().getSheetByName(sheetName);
  if (!sheet || sheet.getLastRow() < 2) return 0;
  const data = sheet.getDataRange().getValues();
  const yi = data[0].map(String).indexOf("Year");
  if (yi < 0) return 0;
  let latest = 0;
  for (let i = 1; i < data.length; i++) {
    const y = Number(data[i][yi]);
    if (y && y > latest) latest = y;
  }
  return latest;
}
