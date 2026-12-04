// CFFB · Scenario Builder — LIVE scoring overlay source
// Pulls MFL's in-progress scoring for the current week, same-origin on the MFL
// league page (no API key — the session cookie authorizes it), exactly like the
// Live Scoring / Roster Board widgets. Exposes window.CFFB_SB_LIVE.fetch() which
// returns a normalized snapshot the engine overlays onto its open games:
//   { week, matchups: [ { fids:[a,b], scores:[a,b], state:'PRE'|'LIVE'|'FINAL', rem } ] }
// rem = fraction of game clock left across both sides' starters (1 = not started,
// 0 = all final). Returns null when not embedded on the MFL page or on any error,
// so the offline preview simply keeps the season-pace projection.
(function () {
  'use strict';

  function ctx() {
    try {
      var origin = location.origin;
      var m = String(location.href || '').match(/\/(20\d{2})\//);
      var year = m ? m[1] : String(new Date().getFullYear());
      var league = window.league_id || '';
      if (!league) return null;                 // not on an MFL league page
      return { origin: origin, year: year, league: String(league) };
    } catch (e) { return null; }
  }

  function liveWeek() {
    return parseInt(window.currentWeek, 10) || parseInt(window.liveScoringWeek, 10) || 0;
  }

  function asArray(x) { return x == null ? [] : (Array.isArray(x) ? x : [x]); }

  // MFL gameSecondsRemaining: >=3600 / unset = not started, 0<s<3600 = live, <=0 = final.
  function stateOf(gsr) {
    var g = Number(gsr);
    if (!(g < 3600)) return 'PRE';   // NaN / unset / >=3600
    if (g <= 0) return 'FINAL';
    return 'LIVE';
  }

  function fetchLive() {
    var c = ctx(); if (!c) return Promise.resolve(null);
    var wk = liveWeek(); if (!wk) return Promise.resolve(null);
    var url = c.origin + '/' + c.year + '/export?TYPE=liveScoring&L=' + c.league + '&W=' + wk + '&JSON=1';
    return fetch(url, { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        var ls = d && d.liveScoring;
        if (!ls) return { week: wk, matchups: [] };
        var matchups = asArray(ls.matchup).map(function (mu) {
          var fr = asArray(mu.franchise);
          if (fr.length < 2) return null;
          var sides = fr.slice(0, 2).map(function (f) {
            var players = asArray(f.players && f.players.player);
            var starters = players.filter(function (p) { return p.status !== 'nonstarter'; });
            var pre = 0, live = 0, done = 0, remSec = 0;
            starters.forEach(function (p) {
              var st = stateOf(p.gameSecondsRemaining), g = Number(p.gameSecondsRemaining);
              if (st === 'PRE') { pre++; remSec += 3600; }
              else if (st === 'LIVE') { live++; remSec += (isFinite(g) ? g : 1800); }
              else { done++; }
            });
            return { fid: String(f.id || ''), score: parseFloat(f.score) || 0, pre: pre, live: live, done: done, n: starters.length, remSec: remSec };
          });
          var state = (sides[0].live + sides[1].live) > 0 ? 'LIVE'
            : (sides[0].pre + sides[1].pre) > 0 ? 'PRE' : 'FINAL';
          var tot = sides[0].n + sides[1].n;
          var rem = tot ? (sides[0].remSec + sides[1].remSec) / (tot * 3600) : 0;
          return { fids: [sides[0].fid, sides[1].fid], scores: [sides[0].score, sides[1].score], state: state, rem: rem };
        }).filter(Boolean);
        return { week: wk, matchups: matchups };
      })
      .catch(function () { return null; });
  }

  window.CFFB_SB_LIVE = { ctx: ctx, week: liveWeek, fetch: fetchLive };
})();
