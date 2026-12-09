/* CFFB — Player Awards & Recruiting Dollars: LIVE data adapter.
 *
 * Fetches the Apps Script `?feed=awards` JSON (same /exec deployment as Power
 * Rankings / Standings / Player Ledger) and reshapes it into the two globals the
 * DesignSync component polls for: window.CFFB_AWARDS and window.CFFB_RECRUITING.
 *
 * The component's componentDidMount already waits for both globals and
 * re-renders once they appear, so this adapter only has to set them. It exposes
 * window.__loadPlayerAwards() (returns a Promise) for optional error surfacing,
 * and kicks the load off immediately on execute.
 *
 * __WEBAPP_URL__ is substituted with the live /exec URL at build time.
 */
(function () {
  var FEED_URL = "__WEBAPP_URL__" + (("__WEBAPP_URL__").indexOf("?") >= 0 ? "&" : "?") + "feed=awards";
  // Power Rankings feed = the base /exec with no `feed` param. Used by the
  // Payouts tab for current standings (rank + conference record).
  var PR_URL = "__WEBAPP_URL__";

  // --- Projected-payout constants (League Bylaws, "Buy-In & Payout") ----------
  // Top-25 placement payouts by end-of-year ranking: index 0 = rank #1 ... #25.
  var TOP25 = [600, 300, 235, 200, 170, 150, 140, 135, 130, 125, 120, 115, 110,
               105, 100, 95, 90, 85, 80, 75, 70, 65, 60, 55, 50];
  var CONF_CHAMP = 100;   // $ per projected conference champion
  var CONF_SEMI = 50;     // $ per projected conference runner-up / semi-finalist
  var MAX_POT = 4360;     // Max total pot
  // Power Rankings uses p12/b12/b10; map onto the awards CONFS keys so the
  // Payouts tab reuses the same conference accents, labels and inlined logos.
  var PR_CONF = { p12: "pac", b12: "big12", b10: "b1g", acc: "acc", sec: "sec", aac: "aac" };

  // MFL player headshot — same live path the Roster Board / Player Ledger use.
  // Missing photos 404, so a background-image layer just falls back to the
  // silhouette placeholder underneath (no broken-image icon).
  function photoUrl(pid) {
    return pid ? "https://www46.myfantasyleague.com/player_photos_2014/" + pid + "_thumb.jpg" : "";
  }
  // Normalize imgur page URLs to a direct image (matches rb-data-live imgurDirect).
  function imgurDirect(u) {
    var m = String(u || "").match(/^https?:\/\/(?:www\.)?imgur\.com\/([A-Za-z0-9]+)(?:\.[A-Za-z0-9]+)?$/i);
    return m ? "https://i.imgur.com/" + m[1] + ".png" : (u || "");
  }
  function cleanTeam(t) {
    if (!t) return t;
    return {
      abbr: t.abbr, name: t.name, color: t.color, txt: t.txt, conf: t.conf,
      owner: t.owner || "", logo: imgurDirect(t.logo),
      squareLogo: imgurDirect(t.squareLogo)   // square team icon — used for round badges (front-runner chip)
    };
  }

  // Static presentation constants (colors/labels) — mirror the sample
  // awards-data.js so the component's tabs/accents look identical.
  var CONFS = {
    sec:   { key: "sec",   label: "SEC",     accent: "#C9A227", tint: "rgba(201,162,39,0.14)" },
    b1g:   { key: "b1g",   label: "Big Ten", accent: "#7DA0CC", tint: "rgba(74,111,165,0.16)" },
    acc:   { key: "acc",   label: "ACC",     accent: "#AEB4BA", tint: "rgba(174,180,186,0.16)" },
    big12: { key: "big12", label: "Big 12",  accent: "#D88787", tint: "rgba(184,69,69,0.16)" },
    aac:   { key: "aac",   label: "AAC",     accent: "#D0403F", tint: "rgba(208,64,63,0.16)" },
    pac:   { key: "pac",   label: "Pac-12",  accent: "#3B7DD8", tint: "rgba(59,125,216,0.16)" }
  };

  // Draft-reason chip metadata. The board's per-pick chip has no NFL-team
  // equivalent in Theoretical Draft data, so it is repurposed to show WHY the
  // player is entering the draft (short tag + tint).
  var DRAFT_REASON = {
    GRADUATING:    { label: "GRAD",  color: "#C9A227", txt: "#0A0A0A" },
    EARLY_DECLARE: { label: "EARLY", color: "#3B82C4", txt: "#F5F5F5" },
    RELEASING:     { label: "CUT",   color: "#B84545", txt: "#F5F5F5" },
    COULD_DECLARE: { label: "MAYBE", color: "#6A6A6A", txt: "#F5F5F5" }
  };
  function draftReason(raw) {
    return DRAFT_REASON[String(raw || "").toUpperCase()]
      || { label: "", color: "#1C1C1C", txt: "#F5F5F5" };
  }

  // Trophy display metadata (labels only — finalists come from the feed).
  var NATIONAL_META = {
    heisman:     { name: "Heisman Trophy",  honors: "Most Outstanding Player", pos: "ANY" },
    obrien:      { name: "National QB",      honors: "Best Quarterback",        pos: "QB" },
    walker:      { name: "National RB",      honors: "Best Running Back",       pos: "RB" },
    biletnikoff: { name: "National WR / TE", honors: "Best Receiver",           pos: "WR/TE" },
    coach:       { name: "Coach of the Year", honors: "Top Head Coach",         pos: "HC", isCoach: true }
  };

  function reshape(feed) {
    var confOrder = feed.confOrder && feed.confOrder.length
      ? feed.confOrder
      : ["sec", "b1g", "acc", "big12", "aac", "pac"];
    var nationalOrder = feed.nationalOrder || ["heisman", "obrien", "walker", "biletnikoff", "coach"];

    // Conferences map (only those present in the data).
    var conferences = {};
    confOrder.forEach(function (id) { if (CONFS[id]) conferences[id] = CONFS[id]; });

    // National awards: attach display metadata to the feed's finalists.
    var national = {};
    nationalOrder.forEach(function (key) {
      var meta = NATIONAL_META[key] || { name: key, honors: "", pos: "ANY" };
      var finalists = ((feed.national && feed.national[key] && feed.national[key].finalists) || []).map(function (f) {
        return {
          rank: f.rank, name: f.name, pos: f.pos,
          cls: f.team ? (f.team.owner || "") : "",   // repurposed slot: owning manager
          playerId: f.playerId || "", photo: photoUrl(f.playerId),
          posRank: f.posRank,
          pts: f.pts, pctTeam: f.pctTeam, confPts: f.confPts || 0,
          teamWins: f.teamWins, awardScore: f.awardScore,
          team: cleanTeam(f.team)
        };
      });
      national[key] = {
        key: key, name: meta.name, honors: meta.honors, pos: meta.pos,
        isCoach: !!meta.isCoach, finalists: finalists
      };
    });

    // Conference tiers: pass through, repurposing cls -> owning manager.
    var confTiers = {};
    Object.keys(feed.confTiers || {}).forEach(function (cid) {
      var t = feed.confTiers[cid];
      var mapTier = function (arr) {
        return (arr || []).map(function (p) {
          return {
            pos: p.pos, name: p.name,
            cls: p.team ? (p.team.owner || "") : "",
            playerId: p.playerId || "", photo: photoUrl(p.playerId),
            posRank: p.posRank, pts: p.pts, pctTeam: p.pctTeam, confPts: p.confPts,
            awardScore: p.awardScore, team: cleanTeam(p.team)
          };
        });
      };
      confTiers[cid] = { first: mapTier(t.first), second: mapTier(t.second), third: mapTier(t.third) };
    });

    window.CFFB_AWARDS = {
      season: String(feed.season),
      week: feed.weeksPlayed || "",
      conferences: conferences,
      national: national,
      nationalOrder: nationalOrder,
      confOrder: confOrder,
      confTiers: confTiers
    };

    var rec = feed.recruiting || { teams: {} };
    var recTeams = rec.teams || {};
    Object.keys(recTeams).forEach(function (fid) {
      if (!recTeams[fid]) return;
      recTeams[fid].logo = imgurDirect(recTeams[fid].logo);
      recTeams[fid].squareLogo = imgurDirect(recTeams[fid].squareLogo);
    });
    window.CFFB_RECRUITING = {
      season: Number(feed.season),
      week: rec.weeksPlayed || feed.weeksPlayed || "",
      totalWeeks: 14,
      status: rec.status || feed.status || "PROJECTED",
      teams: recTeams
    };

    // NFL Draft board (Theoretical Draft data). owners are franchise ids so they
    // resolve against CFFB_RECRUITING.teams (also keyed by franchise id). The
    // draft-logo data URI, when present, is injected by the build as a global.
    var nd = feed.theoreticalDraft || { picks: [], rounds: 0, bonusScale: [] };
    var draftPicks = (nd.picks || []).map(function (p) {
      var r = draftReason(p.reason);
      return {
        player: p.player, pos: p.pos, bonus: p.bonus,
        round: p.round, order: p.order,
        playerId: p.playerId || "", photo: photoUrl(p.playerId),
        owners: p.owners || [],
        ownerReasons: p.ownerReasons || {},   // per-copy reason (GRADUATING vs COULD_DECLARE…)
        nfl: r.label, nflColor: r.color, nflTxt: r.txt
      };
    });
    window.CFFB_NFLDRAFT = {
      year: nd.year || Number(feed.season) || "",
      rounds: nd.rounds || draftPicks.reduce(function (m, p) { return Math.max(m, p.round); }, 0),
      logo: (typeof window !== "undefined" && window.__CFFB_DRAFT_LOGO) || "",
      bonusScale: nd.bonusScale || [],
      picks: draftPicks
    };
  }

  window.__loadPlayerAwards = function () {
    return fetch(FEED_URL, { credentials: "omit" })
      .then(function (r) { return r.json(); })
      .then(function (feed) {
        if (feed && feed.error) throw new Error(feed.error);
        reshape(feed);
        return feed;
      })
      .catch(function (e) {
        console.error("[CFFB Player Awards] feed load failed:", e && e.message ? e.message : e);
        throw e;
      });
  };

  // Reshape the Power Rankings payload into the standings the Payouts tab needs.
  // The component's buildPayouts() does the rank->$ join and conf-award assignment.
  function reshapePayouts(feed) {
    var season = Number(feed.season) || 0;
    // Conference Championship week = regular-season weeks + 1 (13 for 2024+,
    // 14 for 2021-23). The CCG is the week-ccgWeek game flagged conf:true; the
    // winner is that conference's champion, the loser the runner-up. Derived from
    // the PR payload exactly like Projections/sb-data-live.js (no server field).
    var ccgWeek = (season <= 2023 ? 13 : 12) + 1;
    var ccgByConf = {};   // normalized conf -> { champ: fid, runnerup: fid }
    (feed.teams || []).forEach(function (t) {
      var c = PR_CONF[t.conf] || t.conf;
      if (ccgByConf[c]) return;   // first week-ccgWeek conf game claims the conference
      var g = (t.games || []).filter(function (x) { return x.week === ccgWeek && x.conf; })[0];
      if (!g) return;
      var win = (g.result === "W") || (g.win === true) || (Number(g.my) > Number(g.ov));
      ccgByConf[c] = win ? { champ: t.id, runnerup: g.opp } : { champ: g.opp, runnerup: t.id };
    });

    window.CFFB_PAYOUTS = {
      season: season || "",
      week: feed.weeksPlayed || "",
      status: feed.status || "PROJECTED",
      maxPot: MAX_POT, confChamp: CONF_CHAMP, confSemi: CONF_SEMI, top25: TOP25,
      ccgConfs: Object.keys(ccgByConf),   // conferences whose CCG has been played
      teams: (feed.teams || []).map(function (t) {
        var c = PR_CONF[t.conf] || t.conf;
        var r = ccgByConf[c] || {};
        return {
          id: t.id, abbr: t.abbr, name: t.name, owner: t.owner || "",
          conf: c,
          color: t.bg || "#2A2A2A", txt: t.fg || "#F5F5F5", pill: imgurDirect(t.pill),
          rank: Number(t.rank) || 999,
          W: Number(t.W) || 0, L: Number(t.L) || 0,
          cW: Number(t.cW) || 0, cL: Number(t.cL) || 0,
          confResult: r.champ === t.id ? "champ" : (r.runnerup === t.id ? "runnerup" : null)
        };
      })
    };
  }

  window.__loadPlayerPayouts = function () {
    return fetch(PR_URL, { credentials: "omit" })
      .then(function (r) { return r.json(); })
      .then(function (feed) {
        if (feed && feed.error) throw new Error(feed.error);
        reshapePayouts(feed);
        return feed;
      })
      .catch(function (e) {
        // Non-fatal: the other three tabs still render without standings.
        console.error("[CFFB Player Awards] payouts feed load failed:", e && e.message ? e.message : e);
      });
  };

  // Kick off immediately; the component picks the globals up when they land.
  window.__loadPlayerAwards();
  window.__loadPlayerPayouts();
})();
