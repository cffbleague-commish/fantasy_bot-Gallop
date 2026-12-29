/**
 * LEAGUE ALMANAC WEB APP (standalone project, bound to the Almanac sheet)
 *
 * Public HTTPS endpoint that returns the league's full cross-season history as
 * JSON for the MFL home-page message ("League Almanac" React app).
 *
 * Deploy:  Apps Script editor -> Deploy -> New deployment -> Web app
 *          Execute as: Me   Who has access: Anyone
 *          Copy the /exec URL into MFL Website Design/build-almanac.js
 *          (or set AL_WEBAPP_URL when running the build). Redeploy after edits.
 *
 * Reads the Almanac_* tabs in THIS workbook (written by AlmanacImport.gs) and
 * FranchiseLookup from the MAIN workbook (team colors/logos). The app reads three
 * window globals; the client adapter (almanac-data-live.js) splits this payload:
 *   payload.almanac -> window.CFFB_ALMANAC
 *   payload.draft   -> window.CFFB_DRAFT
 *   payload.bonus   -> window.CFFB_BONUS
 *
 * The recruiting-$/payout view RECOMPUTES each team's money client-side from the
 * rule rates (bonus/payout below) × achievements already in `almanac`. The feed
 * therefore ships only the rule rates plus rivalry-wager / College-GameDay event
 * lines (the sole $ not derivable from season data).
 */

const ALM_CACHE_KEY = "almanac_payload_v1";
const ALM_CACHE_TTL_SECONDS = 600;

const ALM_TABS = {
  teams: "Almanac_Teams", seasons: "Almanac_Seasons", honors: "Almanac_Honors", draft: "Almanac_Draft",
  bonus: "Almanac_Bonus", rivalries: "Almanac_Rivalries", games: "Almanac_Games", index: "Almanac_Index"
};

// Component conference keys (uppercase; B10/B12/P12, not b1g/big12/pac).
const ALM_CONF_ORDER = ["SEC", "B10", "ACC", "B12", "P12", "AAC"];
const ALM_CONF_META = {
  SEC: { label: "SEC", name: "Southeastern",   accent: "#C9A227" },
  B10: { label: "B10", name: "Big Ten",        accent: "#4A6FA5" },
  ACC: { label: "ACC", name: "Atlantic Coast", accent: "#8B4A5C" },
  B12: { label: "B12", name: "Big 12",         accent: "#B84545" },
  P12: { label: "P12", name: "Pac-12",         accent: "#5C7A6A" },
  AAC: { label: "AAC", name: "American",       accent: "#6B5C8B" }
};

/** Recruiting-$/payout RULE rates (from ALM_CONFIG). Tune to match bylaws. */
function almBonusRules() {
  const rd = ALM_CONFIG.recruitingDollars || {};
  const n = function (v, d) { const x = Number(v); return isNaN(x) ? d : x; };
  return {
    bonus: {
      win: n(rd.regularSeasonWinValue, 1), rivalryWager: 0, gameday: n(rd.gamedayValue, 1),
      heisman: n(rd.heismanValue, 5), obrien: n(rd.nationalPositionValue, 5),
      walker: n(rd.nationalPositionValue, 5), biletnikoff: n(rd.nationalPositionValue, 5),
      allAmerica: n(rd.firstTeamAllConfValue, 5), draft: { 1: 5, 2: 4, 3: 3, 4: 2, 5: 1 }
    },
    // League payout structure: end-of-year Top-25 ranking payout (explicit per-rank table,
    // rankTable[finalRank-1] in $; $0 beyond #25), plus a conference-championship-game
    // play-in payout (confGame, both participants) and a conference-title payout (confTitle,
    // the CCG winner). rankTable is the real (non-linear) bylaws scale.
    payout: {
      rankTable: [600, 300, 235, 200, 170, 150, 140, 135, 130, 125, 120, 115, 110, 105, 100,
                  95, 90, 85, 80, 75, 70, 65, 60, 55, 50],
      confGame: 50, confTitle: 50
    }
  };
}

// ============================================================================
// PUBLIC ENDPOINT
// ============================================================================

function doGet(e) {
  return serveAlmanacFeed(e);
}

function serveAlmanacFeed(e) {
  try {
    const cache = CacheService.getScriptCache();
    const nocache = e && e.parameter && e.parameter.nocache;
    const cached = nocache ? null : cache.get(ALM_CACHE_KEY);
    if (cached) return almJsonResponse(cached);

    const overrideYear = e && e.parameter && e.parameter.year ? Number(e.parameter.year) : undefined;
    const payload = buildAlmanacPayload(overrideYear);
    const body = JSON.stringify(payload);

    if (body.length < 90000) cache.put(ALM_CACHE_KEY, body, ALM_CACHE_TTL_SECONDS);
    return almJsonResponse(body);
  } catch (err) {
    return almJsonResponse(JSON.stringify({ error: String((err && err.message) || err) }));
  }
}

function clearAlmanacCache() {
  CacheService.getScriptCache().remove(ALM_CACHE_KEY);
  Logger.log("Almanac cache cleared.");
}

// ============================================================================
// PAYLOAD BUILDER
// ============================================================================

function buildAlmanacPayload(overrideYear) {
  const franchises = almReadFranchiseLookup();   // from MAIN workbook

  const teamsTab    = almReadAlmTab(ALM_TABS.teams);
  const seasonsTab = almReadAlmTab(ALM_TABS.seasons);
  const honorsTab   = almReadAlmTab(ALM_TABS.honors);
  const draftTab    = almReadAlmTab(ALM_TABS.draft);
  const bonusTab    = almReadAlmTab(ALM_TABS.bonus);
  const rivalryTab  = almReadAlmTab(ALM_TABS.rivalries);
  const gamesTab    = almReadAlmTab(ALM_TABS.games);

  // Almanac_Teams is a per-year identity log (one row per FID per season). Use the
  // LATEST year's row per FID for display; the full history stays on-sheet for lookup.
  // Ties name/logo to the immutable FID over time and preserves era-accurate logos.
  const identity = {}, identityYr = {};
  teamsTab.rows.forEach(function (row) {
    const g = almCell(row, teamsTab.idx);
    const fid = almNormalizeId(g(["FID", "FranchiseID", "Franchise ID"]));
    if (!fid) return;
    const yr = Number(g(["Year"])) || 0;
    if (identityYr[fid] != null && yr < identityYr[fid]) return;   // keep most recent year
    identityYr[fid] = yr;
    identity[fid] = {
      name: String(g(["TeamName", "Team Name", "School", "Name"]) || "").trim(),
      abbr: String(g(["Abbr", "Abbreviation"]) || "").trim(),
      conf: confKeyAlmanac(g(["Conference", "Conf"])),
      logo: almImgurDirect(g(["Logo", "LogoURL", "Logo URL", "Franchise Logo"]) || ""),
      squareLogo: almImgurDirect(g(["SquareLogo", "Square Logo", "Team Logo"]) || ""),
      color: String(g(["Color", "Primary Color", "PrimaryColor", "BG"]) || "").trim(),
      txt: String(g(["TextColor", "Text Color", "Secondary Color", "SecondaryColor", "FG"]) || "").trim()
    };
  });

  // ---- Teams / identity (KEY = FranchiseID) ----
  const teamAgg = {};
  seasonsTab.rows.forEach(function (row) {
    const g = almCell(row, seasonsTab.idx);
    const fid = almNormalizeId(g(["FID", "FranchiseID", "Franchise ID"]));
    if (!fid) return;
    const year = Number(g(["Year"]));
    const t = teamAgg[fid] || (teamAgg[fid] = { minYear: year, maxYear: year });
    t.minYear = Math.min(t.minYear, year);
    if (year >= t.maxYear) {
      t.maxYear = year;
      t.latestCoach = String(g(["Coach", "Manager"]) || t.latestCoach || "");
      t.latestConf = confKeyAlmanac(g(["Conference", "Conf"]) || t.latestConf || "");
      t.abbr = String(g(["Abbr", "Abbreviation"]) || t.abbr || "");
      t.name = String(g(["School", "TeamName", "Team Name", "Name"]) || t.name || "");
    }
  });

  const teams = {};
  const order = Object.keys(teamAgg).sort(function (a, b) {
    return (teamAgg[b].maxYear - teamAgg[a].maxYear) || a.localeCompare(b);
  });
  order.forEach(function (fid) {
    const t = teamAgg[fid], meta = franchises[fid] || {}, id = identity[fid] || {};
    // Precedence: Almanac_Teams (authoritative) -> per-season captured -> live FranchiseLookup -> fid.
    teams[fid] = {
      abbr: id.abbr || t.abbr || meta.abbr || fid,
      name: id.name || t.name || meta.name || fid,
      manager: id.manager || t.latestCoach || meta.owner || "",
      since: t.minYear,
      color: id.color || meta.bg || "#2A2A2A",
      txt: id.txt || meta.fg || "#F5F5F5",
      logo: id.logo || almImgurDirect(meta.logo || ""),         // pill/detail logo (most recent)
      squareLogo: id.squareLogo || almImgurDirect(meta.squareLogo || "")   // Schools hero background image
    };
  });

  const confOfTeam = {};
  order.forEach(function (fid) {
    const ck = (identity[fid] && identity[fid].conf) || teamAgg[fid].latestConf;
    if (ck) confOfTeam[fid] = ck;
  });

  const leagueConfMeta = {};
  const leagueConfOrder = [];
  ALM_CONF_ORDER.forEach(function (ck) {
    const members = order.filter(function (fid) { return confOfTeam[fid] === ck; });
    if (!members.length) return;
    leagueConfOrder.push(ck);
    leagueConfMeta[ck] = { label: ALM_CONF_META[ck].label, name: ALM_CONF_META[ck].name, accent: ALM_CONF_META[ck].accent, teams: members };
  });

  // ---- Honors by year ----
  const honorsByYear = {};
  const confOfPlayer = {};
  const cotyByFid = {};   // Coach-of-the-Year wins per franchise (team-level award)
  honorsTab.rows.forEach(function (row) {
    const g = almCell(row, honorsTab.idx);
    const year = Number(g(["Year"]));
    if (!year) return;
    const award = String(g(["Award", "AwardType"]) || "").trim();
    const player = String(g(["Player", "PlayerName"]) || "").trim();
    const pos = String(g(["Position", "Pos"]) || "").trim();
    const fid = almNormalizeId(g(["FID", "FranchiseID", "Franchise ID"]));
    const ck = confKeyAlmanac(g(["Conference", "Conf"]));
    const detail = String(g(["Detail", "Stat", "StarterPoints"]) || "").trim();
    // Coach of the Year is a TEAM award, not a player honor — tally it per franchise
    // (Almanac_Honors already holds only the Rank-1 winner per year, see the importer).
    if (almIsCoachOfYear(award)) { if (fid) cotyByFid[fid] = (cotyByFid[fid] || 0) + 1; return; }
    if (!player) return;
    if (ck && !confOfPlayer[player]) confOfPlayer[player] = ck;
    // MFL headshot (80x107 jpg) from the player's MFL ID; protocol-relative so it is
    // safe inside the component's inline-style background-image (the ':'-split parser).
    const mflId = String(g(["MFLID", "MFL_Player_ID", "MFL ID"]) || "").trim();
    const photo = mflId ? "//www46.myfantasyleague.com/player_photos_2014/" + mflId + "_thumb.jpg" : "";
    const H = honorsByYear[year] || (honorsByYear[year] = { national: {}, conf: {} });
    const natKey = almNationalAwardKey(award);
    if (natKey) { H.national[natKey] = [player, pos, fid, detail, photo]; return; }
    const tier = almAllConfTier(award);
    // [pos, player, fid, photo] — the 4th element (headshot) lets the all-conference cards
    // show the player's MFL profile picture, same as the national-award Season Hardware.
    if (tier && ck) { const bt = H.conf[ck] || (H.conf[ck] = { 1: [], 2: [], 3: [] }); bt[tier].push([pos, player, fid, photo]); }
  });

  // Attach Coach-of-the-Year win counts to each team (0 if none) for the Coaches view.
  order.forEach(function (fid) { teams[fid].coty = cotyByFid[fid] || 0; });

  // ---- Bonus events (rivalry / gameday) keyed by abbr ----
  const abbrOf = {};
  order.forEach(function (fid) { abbrOf[fid] = teams[fid].abbr; });
  const rivalryWagers = [], gamedays = [], bonusSeen = {};
  bonusTab.rows.forEach(function (row) {
    const g = almCell(row, bonusTab.idx);
    const year = Number(g(["Year"]));
    const fid = almNormalizeId(g(["FID", "FranchiseID", "Franchise ID"]));
    if (!year || !fid || !abbrOf[fid]) return;
    // Skip duplicate year+fid rows (same team imported from two sources).
    const bk = year + "|" + fid;
    if (bonusSeen[bk]) return;
    bonusSeen[bk] = true;
    const riv = almNumOrZero(g(["RivalryRD", "Rivalry $", "Rivalry"]));
    const gd = almNumOrZero(g(["GameDayRD", "College Gameday $", "GameDay", "Gameday"]));
    if (riv) rivalryWagers.push(year + "|" + abbrOf[fid] + "|" + riv);
    if (gd) gamedays.push(year + "|" + abbrOf[fid] + "|" + gd);
  });

  // ---- Seasons ----
  const bySeasonRows = {};
  seasonsTab.rows.forEach(function (row) {
    const g = almCell(row, seasonsTab.idx);
    const year = Number(g(["Year"]));
    if (!year) return;
    (bySeasonRows[year] || (bySeasonRows[year] = [])).push(g);
  });
  const seasonYears = Object.keys(bySeasonRows).map(Number).sort(function (a, b) { return a - b; });

  const seasons = seasonYears.map(function (year) {
    const rowsG = bySeasonRows[year];
    const entries = rowsG.map(function (g) {
      return {
        fid: almNormalizeId(g(["FID", "FranchiseID", "Franchise ID"])),
        W: almNumOrZero(g(["Wins", "W"])), L: almNumOrZero(g(["Losses", "L"])),
        pf: almNumOrZero(g(["PF", "PointsFor"])), pa: almNumOrZero(g(["PA", "PointsAgainst"])),
        cw: almNumOrZero(g(["ConfWins", "Conf. Wins", "ConfW"])), cl: almNumOrZero(g(["ConfLosses", "Conf. Losses", "ConfL"])),
        rank: almNumOrZero(g(["FinalRank", "Ranking", "Rank"])),
        result: String(g(["Result"]) || "").trim().toUpperCase(), title: String(g(["TitleScore"]) || "").trim(),
        division: String(g(["Division", "Div"]) || "").trim(),
        dw: almNumOrZero(g(["DivWins", "Div. Wins"])), dl: almNumOrZero(g(["DivLosses", "Div. Losses"])),
        divChamp: String(g(["DivChamp"]) || "").trim() !== ""
      };
    }).filter(function (e) { return e.fid; });

    // Dedup by FID so a season accidentally imported from two sources (CURRENT +
    // LEGACY:<year>) shows each team once, not twice. Prefer the richer row
    // (an explicit Result / a final rank) when both exist.
    const bestByFid = {};
    entries.forEach(function (e) {
      const prev = bestByFid[e.fid];
      if (!prev) { bestByFid[e.fid] = e; return; }
      const score = function (x) { return (x.result && x.result !== "—" ? 2 : 0) + (x.rank ? 1 : 0); };
      if (score(e) > score(prev)) bestByFid[e.fid] = e;
    });
    const dedupEntries = Object.keys(bestByFid).map(function (k) { return bestByFid[k]; });
    entries.length = 0;
    Array.prototype.push.apply(entries, dedupEntries);

    entries.sort(function (a, b) {
      if (a.rank && b.rank) return a.rank - b.rank;
      if (a.rank) return -1; if (b.rank) return 1;
      const wa = a.W + a.L ? a.W / (a.W + a.L) : 0, wb = b.W + b.L ? b.W / (b.W + b.L) : 0;
      return (wb - wa) || (b.pf - a.pf);
    });

    const standings = entries.map(function (e) { return [e.fid, e.W, e.L, almRound1(e.pf), almRound1(e.pa)]; });
    const confRecords = {};
    entries.forEach(function (e) { confRecords[e.fid] = [e.cw, e.cl]; });

    // Divisions (pre-2026 only) — additive fields the current app ignores; ready
    // for a later UI pass. divisions: fid->name; divRecords: fid->[dw,dl];
    // divChampions: [fid,…]; divisionsByConf: conf->{ division->[fid,…] }.
    const divisions = {}, divRecords = {}, divChampions = [], divisionsByConf = {};
    let hasDivisions = false;
    entries.forEach(function (e) {
      if (!e.division) return;
      hasDivisions = true;
      divisions[e.fid] = e.division;
      divRecords[e.fid] = [e.dw, e.dl];
      if (e.divChamp) divChampions.push(e.fid);
      const ck = confOfTeam[e.fid] || "";
      const byConf = divisionsByConf[ck] || (divisionsByConf[ck] = {});
      (byConf[e.division] || (byConf[e.division] = [])).push(e.fid);
    });

    let champion = null, runnerUp = null, finalScore = "";
    entries.forEach(function (e) {
      if (e.result === "CHAMP") { champion = e.fid; if (e.title) finalScore = e.title; }
      else if (e.result === "RUNNERUP" || e.result === "RUNNER-UP") runnerUp = e.fid;
    });
    // The component's bracket() reads T[champion].abbr / T[runnerUp].abbr UNGUARDED,
    // so BOTH must always be valid team keys or it throws and the whole almanac
    // fails to render. When playoff results are missing for a season, fall back to
    // the top-two finishers (entries is sorted by final rank).
    if (!champion && entries.length) champion = entries[0].fid;
    if (!runnerUp) {
      for (var ri = 0; ri < entries.length; ri++) {
        if (entries[ri].fid !== champion) { runnerUp = entries[ri].fid; break; }
      }
    }
    if (!runnerUp) runnerUp = champion; // last resort (degenerate 1-team season)

    const H = honorsByYear[year] || { national: {}, conf: {} };
    const awards = {
      heisman: H.national.heisman || null, obrien: H.national.obrien || null,
      walker: H.national.walker || null, biletnikoff: H.national.biletnikoff || null
    };

    const allConfByConf = {}, allAmericaByConf = {}, allAmerica = [];
    leagueConfOrder.forEach(function (ck) {
      const t = H.conf[ck] || { 1: [], 2: [], 3: [] };
      const ordered = { 1: almOrderConf(t[1]), 2: almOrderConf(t[2]), 3: almOrderConf(t[3]) };
      allConfByConf[ck] = ordered; allAmericaByConf[ck] = ordered[1];
      ordered[1].forEach(function (p) { allAmerica.push(p); });
    });

    const poll = entries.map(function (e, i) {
      return { rank: i + 1, program: (teams[e.fid] || {}).name || e.fid, conf: confOfTeam[e.fid] || "", record: e.W + "-" + e.L, move: 0 };
    });

    return {
      year: year, weeks: ALM_CONFIG.getRegularSeasonWeeks(year),
      champion: champion, runnerUp: runnerUp, finalScore: finalScore, title: "", note: "",
      standings: standings, confRecords: confRecords, awards: awards,
      allConfByConf: allConfByConf, allAmericaByConf: allAmericaByConf, allAmerica: allAmerica, poll: poll,
      hasDivisions: hasDivisions, divisions: divisions, divRecords: divRecords,
      divChampions: divChampions, divisionsByConf: divisionsByConf
    };
  });

  // ---- Head-to-head + big games ----
  const gamesSeen = {};
  const games = gamesTab.rows.map(function (row) {
    const g = almCell(row, gamesTab.idx);
    return {
      year: Number(g(["Year"])), week: Number(g(["Week"])),
      round: String(g(["Round"]) || "").trim().toUpperCase(),
      wFid: almNormalizeId(g(["WinnerFID", "Winner FID"])), lFid: almNormalizeId(g(["LoserFID", "Loser FID"])),
      wScore: almNumOrZero(g(["WinnerScore", "Winner Score"])), lScore: almNumOrZero(g(["LoserScore", "Loser Score"])),
      tags: String(g(["Tags"]) || "").trim()
    };
  }).filter(function (x) {
    if (!x.wFid || !x.lFid) return false;
    // Dedup identical games: if a year is imported from two sources (CURRENT + LEGACY),
    // the same matchup would otherwise double-count in H2H / records.
    const key = x.year + "|" + x.week + "|" + x.wFid + "|" + x.lFid;
    if (gamesSeen[key]) return false;
    gamesSeen[key] = true;
    return true;
  });

  const h2h = {};
  order.forEach(function (a) { h2h[a] = {}; order.forEach(function (b) { h2h[a][b] = a === b ? null : { w: 0, l: 0, games: 0 }; }); });
  games.forEach(function (gm) {
    if (!h2h[gm.wFid] || !h2h[gm.wFid][gm.lFid]) return;
    h2h[gm.wFid][gm.lFid].w++; h2h[gm.wFid][gm.lFid].games++;
    h2h[gm.lFid][gm.wFid].l++; h2h[gm.lFid][gm.wFid].games++;
  });
  const bigGames = games.filter(function (gm) { return gm.tags; }).map(function (gm) {
    return gm.year + "|" + gm.week + "|" + gm.wFid + "|" + gm.lFid + "|" + gm.tags;
  });
  // Flat per-game list so the H2H "series" panel can show the REAL game-by-game scores for
  // a selected pair (the component filters this by the two FIDs). "year|week|wFID|lFID|wScore|lScore".
  const gamesFlat = games.map(function (gm) {
    return gm.year + "|" + gm.week + "|" + gm.wFid + "|" + gm.lFid + "|" + almRound1(gm.wScore) + "|" + almRound1(gm.lScore);
  });

  // Conference-championship-game participants + winners per season (Round === "CCG"), for the
  // Recruiting-$ payout model: everyone who PLAYED in a conf game, and each conference winner.
  const ccgByYear = {};
  games.forEach(function (gm) {
    if (gm.round !== "CCG") return;
    const y = ccgByYear[gm.year] || (ccgByYear[gm.year] = { gamers: {}, champs: {} });
    y.gamers[gm.wFid] = 1; y.gamers[gm.lFid] = 1; y.champs[gm.wFid] = 1;
  });
  seasons.forEach(function (s) {
    const y = ccgByYear[s.year] || { gamers: {}, champs: {} };
    s.confGamers = Object.keys(y.gamers);
    s.confChamps = Object.keys(y.champs);
  });

  // ---- Rivalries ----
  const rivalries = rivalryTab.rows.map(function (row) {
    const g = almCell(row, rivalryTab.idx);
    const a = almNormalizeId(g(["TeamA_FID", "TeamAFID", "TeamA"]));
    const b = almNormalizeId(g(["TeamB_FID", "TeamBFID", "TeamB"]));
    return a && b ? [a, b] : null;
  }).filter(Boolean);

  const records = almComputeRecords(games, seasons, teams, order);

  // ---- Draft ----
  const picks = draftTab.rows.map(function (row) {
    const g = almCell(row, draftTab.idx);
    const fid = almNormalizeId(g(["FID", "FranchiseID", "Franchise ID"]));
    const t = teams[fid] || {};
    const round = almNumOrZero(g(["Round", "DraftRound"]));
    const pick = almNumOrZero(g(["Pick", "Overall", "OverallPick"]));
    // Player headshot: the MFL player ID wins (consistent MFL headshot, current + legacy).
    // The explicit Photo URL (an external Player-Database image) is only a fallback for legacy
    // picks whose name didn't resolve to an MFL ID. Both protocol-relative.
    const mflId = String(g(["MFLID", "MFL_Player_ID", "MFL ID"]) || "").trim();
    const photoDirect = almImgurDirect(String(g(["Photo"]) || ""));
    const photo = mflId ? "//www46.myfantasyleague.com/player_photos_2014/" + mflId + "_thumb.jpg" : photoDirect;
    return {
      year: Number(g(["Year"])), pick: pick, round: round || (pick ? Math.ceil(pick / 32) : 0),
      player: String(g(["Player", "PlayerName"]) || ""), pos: String(g(["Position", "Pos"]) || ""), photo: photo,
      school: t.abbr || String(g(["Abbr", "School"]) || fid), schoolName: t.name || String(g(["School"]) || ""),
      schoolColor: t.color || "#2A2A2A", schoolTxt: t.txt || "#F5F5F5",
      schoolSquareLogo: t.squareLogo || "", schoolLogo: t.logo || "", fid: fid,
      schoolConf: confOfTeam[fid] || confKeyAlmanac(g(["Conference", "Conf"])), nfl: String(g(["NFLTeam", "NFL", "NFL Team"]) || "")
    };
  }).filter(function (p) { return p.year && p.player; });
  picks.sort(function (a, b) { return (a.year - b.year) || (a.pick - b.pick); });
  const draftRounds = picks.reduce(function (m, p) { return Math.max(m, p.round); }, 0);

  const rules = almBonusRules();
  return {
    updatedAt: new Date().toISOString(),
    season: overrideYear || (seasonYears.length ? seasonYears[seasonYears.length - 1] : null),
    almanac: {
      founded: seasonYears.length ? seasonYears[0] : null,
      latest: seasonYears.length ? seasonYears[seasonYears.length - 1] : null,
      teams: teams, order: order,
      leagueConfOrder: leagueConfOrder, leagueConfMeta: leagueConfMeta, confOfTeam: confOfTeam,
      confOrder: leagueConfOrder, confMeta: leagueConfMeta, confOfPlayer: confOfPlayer,
      seasons: seasons, h2h: h2h, records: records, rivalries: rivalries, bigGames: bigGames, games: gamesFlat
    },
    draft: { rounds: draftRounds || 5, picks: picks },
    bonus: { placeholder: false, bonus: rules.bonus, payout: rules.payout, rivalryWagers: rivalryWagers, gamedays: gamedays }
  };
}

// ============================================================================
// RECORD BOOK (computed)
// ============================================================================

function almComputeRecords(games, seasons, teams, order) {
  const abbr = function (fid) { return (teams[fid] || {}).abbr || fid; };
  const yrWk = function (gm) { return gm.year + " · Week " + gm.week; };

  let mostWk = null, fewWk = null, mostInLoss = null, fewInWin = null, bigMargin = null, narrowMargin = null;
  games.forEach(function (gm) {
    [[gm.wFid, gm.wScore, true], [gm.lFid, gm.lScore, false]].forEach(function (s) {
      const fid = s[0], pts = s[1], won = s[2];
      if (pts <= 0) return;
      if (!mostWk || pts > mostWk.v) mostWk = { v: pts, fid: fid, when: yrWk(gm) };
      if (!fewWk || pts < fewWk.v) fewWk = { v: pts, fid: fid, when: yrWk(gm) };
      if (!won && (!mostInLoss || pts > mostInLoss.v)) mostInLoss = { v: pts, fid: fid, when: yrWk(gm) };
      if (won && (!fewInWin || pts < fewInWin.v)) fewInWin = { v: pts, fid: fid, when: yrWk(gm) };
    });
    const margin = gm.wScore - gm.lScore;
    if (margin > 0 && (!bigMargin || margin > bigMargin.v)) bigMargin = { v: margin, fid: gm.wFid, opp: gm.lFid, when: yrWk(gm) };
    if (margin >= 0 && (!narrowMargin || margin < narrowMargin.v)) narrowMargin = { v: margin, fid: gm.wFid, opp: gm.lFid, when: yrWk(gm) };
  });

  let mostSeasonPF = null, fewSeasonPF = null, bestDiff = null;
  seasons.forEach(function (s) {
    s.standings.forEach(function (row) {
      const fid = row[0], pf = row[3], pa = row[4];
      if (pf > 0 && (!mostSeasonPF || pf > mostSeasonPF.v)) mostSeasonPF = { v: pf, fid: fid, when: String(s.year) };
      if (pf > 0 && (!fewSeasonPF || pf < fewSeasonPF.v)) fewSeasonPF = { v: pf, fid: fid, when: String(s.year) };
      const diff = pf - pa;
      if (!bestDiff || diff > bestDiff.v) bestDiff = { v: diff, fid: fid, when: String(s.year) };
    });
  });

  const career = {};
  order.forEach(function (fid) { career[fid] = { titles: 0, finals: 0, berths: 0, pf: 0 }; });
  seasons.forEach(function (s) {
    if (s.champion && career[s.champion]) { career[s.champion].titles++; career[s.champion].finals++; }
    if (s.runnerUp && career[s.runnerUp]) career[s.runnerUp].finals++;
    s.standings.forEach(function (row, i) {
      const fid = row[0]; if (!career[fid]) return;
      career[fid].pf += row[3]; if (i < 6) career[fid].berths++;
    });
  });
  const topCareer = function (field) {
    let best = null;
    order.forEach(function (fid) { if (!best || career[fid][field] > career[best][field]) best = fid; });
    return best;
  };

  const seq = {};
  order.forEach(function (fid) { seq[fid] = []; });
  games.slice().sort(function (a, b) { return (a.year - b.year) || (a.week - b.week); }).forEach(function (gm) {
    if (seq[gm.wFid]) seq[gm.wFid].push(true);
    if (seq[gm.lFid]) seq[gm.lFid].push(false);
  });
  let longestW = { v: 0, fid: null }, longestL = { v: 0, fid: null };
  order.forEach(function (fid) {
    let cw = 0, cl = 0;
    seq[fid].forEach(function (win) {
      if (win) { cw++; cl = 0; } else { cl++; cw = 0; }
      if (cw > longestW.v) longestW = { v: cw, fid: fid };
      if (cl > longestL.v) longestL = { v: cl, fid: fid };
    });
  });

  // Playoff / bowl wins from the Round column (POST/QF/SF/FINAL = playoff; BOWL = bowl).
  const POFF = { POST: 1, QF: 1, SF: 1, FINAL: 1 };
  const playoffW = {}, bowlW = {};
  order.forEach(function (fid) { playoffW[fid] = 0; bowlW[fid] = 0; });
  games.forEach(function (gm) {
    if (POFF[gm.round] && playoffW[gm.wFid] != null) playoffW[gm.wFid]++;
    if (gm.round === "BOWL" && bowlW[gm.wFid] != null) bowlW[gm.wFid]++;
  });
  const topOf = function (map) { let b = null; order.forEach(function (fid) { if (b === null || map[fid] > map[b]) b = fid; }); return b; };
  const poffLeader = topOf(playoffW), bowlLeader = topOf(bowlW);

  const R = function (label, rec, fmt, gold) {
    if (!rec || rec.fid == null) return [label, "—", "Not yet recorded", "", !!gold];
    const val = fmt ? fmt(rec.v) : String(rec.v);
    const holder = rec.opp ? abbr(rec.fid) + " over " + abbr(rec.opp) : abbr(rec.fid);
    return [label, val, holder, rec.when || "", !!gold];
  };
  const f1 = function (v) { return almRound1(v).toFixed(1); };
  const plus = function (v) { return (v >= 0 ? "+" : "") + almRound1(v).toFixed(1); };

  return [
    { group: "Single Week", rows: [
      R("Most points, one week", mostWk, f1, true), R("Fewest points, one week", fewWk, f1),
      R("Most points in a loss", mostInLoss, f1), R("Fewest points in a win", fewInWin, f1),
      R("Largest margin", bigMargin, plus), R("Narrowest margin", narrowMargin, plus)
    ] },
    { group: "Single Season", rows: [
      R("Most points, season", mostSeasonPF, function (v) { return String(Math.round(v)); }, true),
      R("Fewest points, season", fewSeasonPF, function (v) { return String(Math.round(v)); }),
      R("Best point differential", bestDiff, function (v) { return (v >= 0 ? "+" : "") + Math.round(v); })
    ] },
    { group: "Streaks & Careers", rows: [
      R("Longest win streak", longestW.v ? longestW : null, function (v) { return v + " games"; }, true),
      R("Longest losing streak", longestL.v ? longestL : null, function (v) { return v + " games"; }),
      R("Most titles", { v: career[topCareer("titles")] ? career[topCareer("titles")].titles : 0, fid: topCareer("titles") }, String),
      R("Most playoff berths", { v: career[topCareer("berths")] ? career[topCareer("berths")].berths : 0, fid: topCareer("berths") }, String),
      R("Most playoff wins", { v: poffLeader ? playoffW[poffLeader] : 0, fid: poffLeader }, String),
      R("Most bowl wins", { v: bowlLeader ? bowlW[bowlLeader] : 0, fid: bowlLeader }, String),
      R("Most career points", { v: career[topCareer("pf")] ? Math.round(career[topCareer("pf")].pf) : 0, fid: topCareer("pf") }, String),
      R("Most title-game appearances", { v: career[topCareer("finals")] ? career[topCareer("finals")].finals : 0, fid: topCareer("finals") }, String)
    ] }
  ];
}

// ============================================================================
// FEED-SIDE HELPERS
// ============================================================================

/** Read an Almanac_* tab from THIS workbook into { idx, rows }. */
function almReadAlmTab(name) {
  const sheet = almSS().getSheetByName(name);
  if (!sheet || sheet.getLastRow() < 2) return { idx: {}, rows: [] };
  const data = sheet.getDataRange().getValues();
  return { idx: almHeaderIndexMap(data[0].map(String)), rows: data.slice(1) };
}

function almCell(row, idx) {
  return function (candidates) {
    for (let i = 0; i < candidates.length; i++) {
      const k = candidates[i];
      if (idx[k] != null && row[idx[k]] != null && String(row[idx[k]]).trim() !== "") return row[idx[k]];
    }
    return "";
  };
}

function almNationalAwardKey(award) {
  const s = String(award || "").toLowerCase().replace(/[^a-z]/g, "");
  if (s.indexOf("heisman") === 0) return "heisman";
  if (s.indexOf("obrien") >= 0 || s === "nationalqb") return "obrien";
  if (s.indexOf("walker") >= 0 || s === "nationalrb") return "walker";
  if (s.indexOf("biletnikoff") >= 0 || s === "nationalwrte" || s === "nationalwr") return "biletnikoff";
  return null;
}

function almAllConfTier(award) {
  const s = String(award || "").toLowerCase();
  if (/\b1st\b|first|_1\b|tier1/.test(s)) return 1;
  if (/\b2nd\b|second|_2\b|tier2/.test(s)) return 2;
  if (/\b3rd\b|third|_3\b|tier3/.test(s)) return 3;
  return null;
}

function almOrderConf(list) {
  const pr = { QB: 0, RB: 1, WR: 2, TE: 3 };
  return (list || []).slice().sort(function (a, b) {
    const pa = pr[a[0]] == null ? 9 : pr[a[0]], pb = pr[b[0]] == null ? 9 : pr[b[0]];
    return pa - pb;
  });
}

function almIsCoachOfYear(award) {
  const s = String(award || "").toLowerCase().replace(/[^a-z]/g, "");
  return s.indexOf("coachofyear") >= 0 || s.indexOf("coachoftheyear") >= 0;
}

function confKeyAlmanac(raw) {
  const s = String(raw || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!s) return "";
  if (s === "sec") return "SEC";
  if (s === "acc") return "ACC";
  if (s === "aac" || s === "american") return "AAC";
  if (s === "b1g" || s === "b10" || s === "bigten" || s === "big10" || s === "bten") return "B10";
  if (s === "big12" || s === "b12" || s === "bigtwelve") return "B12";
  if (s === "pac" || s === "pac12" || s === "p12" || s === "pactwelve") return "P12";
  return raw ? String(raw).toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
}

// ============================================================================
// LOCAL TEST
// ============================================================================

function testBuildAlmanacPayload() {
  const p = buildAlmanacPayload();
  const body = JSON.stringify(p), a = p.almanac;
  Logger.log("Founded: " + a.founded + "  Latest: " + a.latest);
  Logger.log("Teams: " + a.order.length + "  Conferences: " + a.leagueConfOrder.join(", "));
  Logger.log("Seasons: " + a.seasons.length + " (" + a.seasons.map(function (s) { return s.year; }).join(", ") + ")");
  Logger.log("Draft picks: " + p.draft.picks.length + "  Bonus events: " + p.bonus.rivalryWagers.length + " riv / " + p.bonus.gamedays.length + " gd");
  Logger.log("Record groups: " + a.records.map(function (r) { return r.group + "(" + r.rows.length + ")"; }).join(", "));
  Logger.log("Payload size: " + body.length + " bytes (" + (body.length / 1024).toFixed(1) + " KB)");
}
