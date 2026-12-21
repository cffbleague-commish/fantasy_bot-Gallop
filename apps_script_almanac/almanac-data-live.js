/* CFFB — League Almanac: LIVE data adapter.
 *
 * Fetches the Apps Script `?feed=almanac` JSON (same /exec deployment as Power
 * Rankings / Standings / Player Awards) and sets the three globals the League
 * Almanac app polls for:
 *   window.CFFB_ALMANAC   (payload.almanac)
 *   window.CFFB_DRAFT     (payload.draft)
 *   window.CFFB_BONUS     (payload.bonus)
 *
 * The feed already shapes the payload to the exact schema the component expects
 * (buildAlmanacPayload in AlmanacWebApp.gs), so this adapter only splits it. The
 * component's mount logic polls for window.CFFB_ALMANAC and re-renders once it
 * lands, so merely setting the globals is enough. Exposes window.__loadAlmanac()
 * (a Promise) for optional error surfacing and kicks the load off immediately.
 *
 * __WEBAPP_URL__ is substituted with the live /exec URL at build time.
 */
(function () {
  var BASE = "__WEBAPP_URL__";
  var FEED_URL = BASE + (BASE.indexOf("?") >= 0 ? "&" : "?") + "feed=almanac";

  function apply(payload) {
    if (!payload || payload.error) {
      throw new Error("Almanac feed error: " + ((payload && payload.error) || "empty response"));
    }
    if (payload.almanac) window.CFFB_ALMANAC = payload.almanac;
    if (payload.draft) window.CFFB_DRAFT = payload.draft;
    if (payload.bonus) window.CFFB_BONUS = payload.bonus;
    return payload;
  }

  var promise = null;
  window.__loadAlmanac = function () {
    if (promise) return promise;
    promise = fetch(FEED_URL, { credentials: "omit" })
      .then(function (r) {
        if (!r.ok) throw new Error("Almanac feed HTTP " + r.status);
        return r.json();
      })
      .then(apply)
      .catch(function (err) {
        console.error("[CFFB Almanac] load failed:", err);
        // Set safe, correctly-shaped placeholders for ALL THREE globals so the
        // component compiles without throwing (shows an empty almanac rather than
        // the raw {{ }} template). Resolve (don't rethrow) so boot can proceed.
        if (!window.CFFB_ALMANAC) {
          window.CFFB_ALMANAC = { founded: null, latest: null, teams: {}, order: [], seasons: [],
            h2h: {}, records: [], rivalries: [], bigGames: [], confOrder: [], confMeta: {},
            confOfPlayer: {}, leagueConfOrder: [], leagueConfMeta: {}, confOfTeam: {}, __error: String(err) };
        }
        if (!window.CFFB_DRAFT) window.CFFB_DRAFT = { rounds: 5, picks: [] };
        if (!window.CFFB_BONUS) window.CFFB_BONUS = { placeholder: true, bonus: { draft: {} }, payout: {}, rivalryWagers: [], gamedays: [] };
        return window.CFFB_ALMANAC;
      });
    return promise;
  };

  // Kick the fetch off immediately.
  try { window.__loadAlmanac(); } catch (e) { console.error("[CFFB Almanac] adapter error:", e); }
})();
