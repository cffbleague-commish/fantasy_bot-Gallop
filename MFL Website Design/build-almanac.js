#!/usr/bin/env node
// build-almanac.js
// Bundles the "League Almanac" into a single self-contained HTML fragment for an
// MFL home-page message.
//
// The source (apps_script_almanac/League Almanac - League Almanac.html) is a
// custom "bundler" export, but the app itself is a DesignSync component (DCLogic
// + <x-dc>) on the SAME React-based dc-runtime the other CFFB widgets use. This
// build lifts the component out of the bundler export and feeds it LIVE data:
//   - inlines the dc-runtime (the bundler resource referenced by <script src=UUID>)
//   - inlines the design-system + component CSS (bare resets stripped)
//   - inlines the <x-dc> markup + the <script type="text/x-dc"> logic
//   - replaces the three baked data <script src=UUID> blocks with the live
//     adapter (almanac-data-live.js -> ?feed=almanac)
//   - DROPS the ~1.8 MB PNG splash and the one bundled woff2 (plain Google-Fonts
//     @font-face rules remain and load normally in MFL), and drops the baked data,
//     so the fragment is well under MFL's 768 KB limit.
//
// Usage:  node build-almanac.js   (or: npm run build:almanac)

'use strict';

const fs   = require('fs');
const path = require('path');
const zlib = require('zlib');

const DIR      = __dirname;
const SRC_HTML = path.join(DIR, '..', 'apps_script_almanac', 'League Almanac - League Almanac.html');
const DATA_LIVE_PATH = path.join(DIR, '..', 'apps_script_almanac', 'almanac-data-live.js');
const OUT_PATH = path.join(DIR, 'home-message-almanac.html');

// The Almanac is served by its OWN standalone Apps Script deployment (bound to
// the separate Almanac sheet), so it has its own /exec URL — NOT the shared one
// the other widgets use. Set AL_WEBAPP_URL, or paste the deployment URL below.
const ALMANAC_EXEC_URL = 'https://script.google.com/macros/s/AKfycbw6-nxo_iY83ixgHo5czY99mT0NIH8oZNOn32SR3ePE0VwUqBebT8o70mLGO6nw7NPt/exec';
const WEBAPP_URL = process.env.AL_WEBAPP_URL || ALMANAC_EXEC_URL;
if (/REPLACE_WITH/i.test(WEBAPP_URL) || !/^https:\/\/script\.google\.com\/.*\/exec$/.test(WEBAPP_URL)) {
  console.warn('warn: feed URL is not set to a deployed /exec URL. Set AL_WEBAPP_URL=<almanac /exec URL>');
  console.warn('      or edit ALMANAC_EXEC_URL in build-almanac.js, then rebuild — otherwise the live feed 404s.');
}

function read(p) { return fs.readFileSync(p, 'utf-8'); }

// ---------------------------------------------------------------------------
// Pull the bundler sections out of the export.
// ---------------------------------------------------------------------------

const html = read(SRC_HTML);

function section(type) {
  const re = new RegExp('<script type="__bundler/' + type + '"[^>]*>([\\s\\S]*?)</script>');
  const m = html.match(re);
  if (!m) { console.error('ERROR: bundler section not found: ' + type); process.exit(1); }
  return m[1].trim();
}

const manifest = JSON.parse(section('manifest'));
const template = JSON.parse(section('template'));

// Decode a manifest resource to a Buffer (base64, gunzipped when gzip-wrapped).
function decodeResourceBuffer(entry) {
  const raw = entry && entry.data;
  if (typeof raw !== 'string') return Buffer.alloc(0);
  let buf = Buffer.from(raw, 'base64');
  if (buf[0] === 0x1f && buf[1] === 0x8b) { try { buf = zlib.gunzipSync(buf); } catch (e) { /* not gzip */ } }
  return buf;
}
function decodeResource(entry) { return decodeResourceBuffer(entry).toString('utf-8'); }

// The dc-runtime is the one text/javascript resource that drives <x-dc>.
let runtime = null;
Object.keys(manifest).forEach((k) => {
  const entry = manifest[k];
  if (!entry || !/javascript/.test(entry.mime || '')) return;
  const js = decodeResource(entry);
  if (js.indexOf('querySelector("x-dc")') >= 0 || js.indexOf("querySelector('x-dc')") >= 0) {
    runtime = js;
  }
});
if (!runtime) { console.error('ERROR: dc-runtime resource (querySelector("x-dc")) not found in manifest'); process.exit(1); }

// The runtime injects FULL_PAGE_CSS (html,body{...}) only when no $preview is
// present; the component keeps $preview so it is skipped. Neutralize anyway.
runtime = runtime.replace('html,body{height:100%;margin:0}', '');

// ---------------------------------------------------------------------------
// Extract CSS, the <x-dc> markup and the DCLogic from the template.
// ---------------------------------------------------------------------------

// All <style ...>...</style> blocks (design-system vars + component CSS + keyframes).
let css = (template.match(/<style[^>]*>[\s\S]*?<\/style>/g) || [])
  .map((block) => block.replace(/^<style[^>]*>/, '').replace(/<\/style>$/, ''))
  .join('\n');

// Drop the single bundled-font @font-face (it points at a manifest UUID we don't
// inline). The remaining @font-face rules use Google-Fonts URLs and load fine.
css = css.replace(/@font-face\s*\{[^}]*url\(["']?[0-9a-f]{8}-[0-9a-f-]+["']?\)[^}]*\}/gi, '');

const xdcMatch = template.match(/<x-dc>[\s\S]*?<\/x-dc>/);
if (!xdcMatch) { console.error('ERROR: <x-dc> block not found in template'); process.exit(1); }
const xdc = xdcMatch[0];

const dcScriptMatch = template.match(/<script\s+type="text\/x-dc"[\s\S]*?<\/script>/);
if (!dcScriptMatch) { console.error('ERROR: <script type="text/x-dc"> block not found in template'); process.exit(1); }
const dcScript = dcScriptMatch[0];

// ---------------------------------------------------------------------------
// Namespace the almanac so MULTIPLE DesignSync widgets can coexist on one MFL
// page. The dc-runtime mounts via a GLOBAL document.querySelector("x-dc") /
// ("script[data-dc-script]"), so without unique names every widget's inlined
// runtime fights over the FIRST <x-dc> on the page (the almanac rendered its
// logic into another widget's template → "{{ leader.* }} never resolved", and
// never rendered its own). It also injects a global `x-dc{display:none}` that
// would hide other widgets. Rename the almanac's tag + script-marker and point
// THIS runtime copy's selectors (and its hide-CSS) at the renamed names, so the
// almanac runtime only ever finds the almanac's element and other widgets
// (looking for the plain `x-dc` / `data-dc-script`) never match it.
const NS_TAG = 'x-dc-almanac';
runtime = runtime
  .split('querySelector("x-dc")').join('querySelector("' + NS_TAG + '")')
  .split('querySelector("script[data-dc-script]")').join('querySelector("script[data-dc-script-almanac]")')
  .split('x-dc{display:none!important}').join(NS_TAG + '{display:none!important}');
let xdcNs = xdc.replace(/^<x-dc>/, '<' + NS_TAG + '>').replace(/<\/x-dc>$/, '</' + NS_TAG + '>');
let dcScriptNs = dcScript.replace('data-dc-script=""', 'data-dc-script-almanac=""');

// ---------------------------------------------------------------------------
// Component display patches (the baked component was built for a ~10-team demo).
// ---------------------------------------------------------------------------

// (1) Conference filter logos: the component maps conf -> /_blob/... bundler
// assets we don't inline, so the filter chips show no logo. Swap in the real
// conference logo images (same imgur URLs the other CFFB widgets use).
// Protocol-relative (no "https:") — the dc-runtime splits inline styles on ':',
// which would shatter a scheme'd URL inside background-image:url(...).
const ALM_CONF_LOGOS = {
  sec: '//i.imgur.com/xHc56XP.png', b1g: '//i.imgur.com/c6aoyYl.png',
  acc: '//i.imgur.com/mbCFRof.png', big12: '//i.imgur.com/fWrSLJu.png',
  pac12: '//i.imgur.com/1E0TJhR.png', aac: '//i.imgur.com/Ct4aTaU.png'
};
const confLogoLiteral = 'const ALM_CONF_LOGO = {' + Object.keys(ALM_CONF_LOGOS)
  .map((k) => k + ": '" + ALM_CONF_LOGOS[k] + "'").join(', ') + '}';
const beforeConf = dcScriptNs;
dcScriptNs = dcScriptNs.replace(/const ALM_CONF_LOGO = \{[^}]*\}/, confLogoLiteral);
if (dcScriptNs === beforeConf) console.warn('warn: ALM_CONF_LOGO map not found to patch (conf logos may be blank)');

// (2) Head-to-Head grid: at 100 teams `repeat(N,1fr)` collapses every column to
// a few px (smushed) and drifts out of alignment with the header. The grid's
// wrapper already scrolls (overflow:auto, min-width), so give columns a FIXED
// width — readable cells + horizontal scroll + exact header/cell alignment.
const H2H_COL_PX = 54;
const beforeH2h = dcScriptNs;
dcScriptNs = dcScriptNs.split("D.order.length + ',1fr)").join("D.order.length + ',' + " + H2H_COL_PX + " + 'px)");
if (dcScriptNs === beforeH2h) console.warn('warn: H2H grid generator not found to patch (grid may stay smushed)');

// (4) Schools-section hero: use the team's SQUARE logo for the background header
// image (falls back to the regular logo). teams[fid].squareLogo is supplied by the
// feed from FranchiseLookup's "Square Logo", captured per-year in Almanac_Teams.
const beforeSq = dcScriptNs;
dcScriptNs = dcScriptNs
  .replace('const logo = tt.logo ||', 'const logo = (tt.squareLogo || tt.logo) ||')
  .replace("team && team.logo ? React.createElement('img', { src: team.logo,",
           "team && (team.squareLogo || team.logo) ? React.createElement('img', { src: (team.squareLogo || team.logo),");
if (dcScriptNs === beforeSq) console.warn('warn: Schools hero logo not patched (square-logo header may not apply)');

// (5) FRANCHISE LOGOS replace the colored abbreviation pills across ALL tables
// (All-Time, Seasons, Schools, Coaches, Honors, Draft, Record Book, H2H left axis,
// sidebar champion) — matching the other CFFB home messages, which show the wide
// "ripped pill" franchise logo (~250x60 PNG) as the team identity rather than a
// colored abbreviation. Two universal, pattern-based passes:
//
//   SCRIPT pass: every row object reads its abbr as `abbr: <src>.abbr`. Inject a
//   sibling `logo: <src>.logo` so the row exposes the franchise logo URL.
//
//   TEMPLATE pass: every colored pill is `...background:{{V.color}};color:...;
//   color:{{V.txt}};">{{V.abbr}}</span>`. Replace that colored, abbreviation-filled
//   pill with a TRANSPARENT box that shows the franchise logo image (the logo already
//   carries the team's colors + name, so the abbreviation is dropped). Sized to the
//   250x60 ripped-pill aspect so it reads like .cffb-team elsewhere. This matches the
//   ~14 team pills but NOT the H2H column header (plain-text buttons, no color pill),
//   so the header stays abbreviations, per the design.
//
// Logo is a background-image <span>: a missing logo renders as blank space, not a
// broken-image icon. The URL is protocol-relative (//host/...), which the dc-runtime's
// ':'-splitting inline-style parser leaves intact.  REQUIRES the feed redeploy (so logos
// are protocol-relative) — otherwise https: URLs shatter and the box renders blank.
const beforeLogoFields = dcScriptNs;
dcScriptNs = dcScriptNs.replace(/abbr: ([\w.$[\]]+)\.abbr\b/g, 'abbr: $1.abbr, logo: $1.logo');
if (dcScriptNs === beforeLogoFields) console.warn('warn: no `abbr: X.abbr` row builders found (pill logos will be blank)');

// Logo box: 250x60 ripped-pill aspect -> ~4.17:1. background-size:contain letterboxes
// odd-aspect logos, left-aligned. almLogoSpan takes the FULL logo field expression (so
// it works for camelCase bracket fields like g.wLogo, not just <var>.logo).
const almLogoSpan = function (logoField, hpx, wpx) {
  return '<span style="display:inline-block;height:' + hpx + 'px;width:' + wpx + 'px;max-width:100%;'
    + 'vertical-align:middle;background-image:url({{ ' + logoField + ' }});background-size:contain;'
    + 'background-repeat:no-repeat;background-position:left center"></span>';
};
// 22x92 fits the dense standings/coaches/h2h rows.
const ALM_LOGO_BOX = function (v) { return almLogoSpan(v + '.logo', 22, 92); };
const beforePills = xdcNs;
let pillCount = 0;
xdcNs = xdcNs.replace(
  /background:\{\{ (\w+)\.color \}\};color:[^"]*?\{\{ \1\.txt \}\};">\{\{ \1\.abbr \}\}<\/span>/g,
  function (_m, v) { pillCount++; return 'background:transparent;padding:0;">' + ALM_LOGO_BOX(v) + '</span>'; });
if (xdcNs === beforePills) console.warn('warn: no team pills matched for franchise-logo replacement');
else console.log('  replaced ' + pillCount + ' abbr pills with franchise logos (all tables)');

// (6) Head-to-Head: freeze the column-abbreviation header row so the team you are
// comparing against stays visible while scrolling down. The header is the grid div
// with `padding:12px 14px;border-bottom:1px solid var(--border)` inside the
// overflow:auto / max-height:520px scroll box; make it sticky to that box's top
// with an opaque background so cells scroll under it. (The left axis is already
// sticky-left via .alm-stick.)
const beforeSticky = xdcNs;
xdcNs = xdcNs.replace(
  'gap:4px;padding:12px 14px;border-bottom:1px solid var(--border);">',
  'gap:4px;padding:12px 14px;border-bottom:1px solid var(--border);position:sticky;top:0;z-index:20;background:var(--bg-surface);">');
if (xdcNs === beforeSticky) console.warn('warn: H2H header not patched (sticky header not applied)');

// (6b) HEADER READABILITY when frozen. Every sticky header/sub-header must paint ABOVE
// both the data cells (z auto) and the sticky-left team column (.alm-stick z-index:2),
// or the column/cells bleed over it when you scroll both axes. Backgrounds are already
// opaque — the bug is z-index order. Raise the group sub-headers (were z-index:1) above
// the sticky column, and nudge the sticky column's own z-index down a touch so headers win.
const beforeHdrZ = xdcNs;
xdcNs = xdcNs.split('position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:8px;')
             .join('position:sticky;top:0;z-index:6;display:flex;align-items:center;gap:8px;');
if (xdcNs === beforeHdrZ) console.warn('warn: group sub-header z-index not raised');
// (.alm-stick sticky-left column stays at its z-index:2 — already below the frozen
// headers at 6/20 and above the body cells at auto, which is the order we want.)

// (11) STICKY TEAM COLUMN — H2H. Root cause: each body row is a CSS grid and the sticky
// team cell is a GRID ITEM, so its sticky containing block is its own 120px column — it
// releases once that column scrolls off (~after the first column). Fix: convert the body
// row to FLEX with width:max-content, so the sticky cell's containing block is the full
// row and it pins across the whole horizontal scroll. Team pill + data cells get the same
// fixed widths the grid used (120px / 54px), so they stay aligned with the (grid) header.
const beforeH2hFlex = xdcNs;
xdcNs = xdcNs
  .replace('display:grid;grid-template-columns:120px repeat(10,1fr);{{ h2hGrid }};gap:4px;padding:6px 14px;border-bottom:1px solid rgba(42,42,42,.4);align-items:center;',
           'display:flex;width:max-content;gap:4px;padding:6px 14px;border-bottom:1px solid rgba(42,42,42,.4);align-items:center;')
  .replace('justify-self:start;width:max-content;height:26px;', 'flex:0 0 120px;height:26px;')
  .replace('display:flex;align-items:center;justify-content:center;height:30px;border-radius:3px;cursor:pointer;',
           'display:flex;flex:0 0 54px;align-items:center;justify-content:center;height:30px;border-radius:3px;cursor:pointer;');
if (xdcNs === beforeH2hFlex) console.warn('warn: H2H flex conversion not applied');

// (7) Coaches section: add a "COTY" (Coach of the Year) column showing how many times
// each franchise's coach won it. Count comes from the feed (teams[fid].coty, surfaced
// here as t.coty on the managers row). The Coaches header is generic (sc-for managerCols)
// but the body row is a HARDCODED grid, so we add: a row field, a header column, one grid
// track (header + body grids), and one body cell — all kept in the same column order.
const beforeCoty = dcScriptNs;
dcScriptNs = dcScriptNs
  .replace(
    "ringColor: e.titles ? 'var(--gold)' : 'var(--fg-tertiary)',",
    "ringColor: e.titles ? 'var(--gold)' : 'var(--fg-tertiary)', coty: t.coty ? t.coty : '—', cotyNum: t.coty || 0, cotyColor: t.coty ? 'var(--gold)' : 'var(--fg-tertiary)',")
  .replace(
    "{ label: 'Rings', key: 'ringsNum', align: 'right', gold: true },",
    "{ label: 'Rings', key: 'ringsNum', align: 'right', gold: true }, { label: 'COTY', key: 'cotyNum', align: 'right', gold: true },");
if (dcScriptNs === beforeCoty) console.warn('warn: Coaches COTY row/column not patched');

const beforeCotyTpl = xdcNs;
xdcNs = xdcNs
  // Extend BOTH the header and body grids (identical track lists) by one column.
  .split('grid-template-columns:36px 78px 1fr 62px 68px 56px 62px 58px 66px')
  .join('grid-template-columns:36px 78px 1fr 62px 68px 56px 62px 58px 66px 60px')
  // Add the COTY body cell right after the Rings cell.
  .replace(
    'color:{{ m.ringColor }};" class="cffb-num">{{ m.rings }}</span>',
    'color:{{ m.ringColor }};" class="cffb-num">{{ m.rings }}</span>'
      + '<span style="text-align:right;font-weight:700;font-size:15px;color:var(--fg-tertiary);color:{{ m.cotyColor }};" class="cffb-num">{{ m.coty }}</span>');
if (xdcNs === beforeCotyTpl) console.warn('warn: Coaches COTY template (grid/cell) not patched');

// (8) Season Hardware cards: show the award winner's MFL headshot. The feed appends the
// photo URL as the 5th element of each national-award tuple (a[4], from the winner's MFL
// Player ID). Add `photo` to the card row object and float a small portrait in the card's
// top-right; sc-if hides it cleanly when a winner has no MFL ID/photo.
const beforeHw = dcScriptNs;
dcScriptNs = dcScriptNs.replace(
  "stat: a[3], labelColor: gold ? 'var(--gold)' : 'var(--fg-tertiary)' };",
  "stat: a[3], photo: a[4] || '', labelColor: gold ? 'var(--gold)' : 'var(--fg-tertiary)' };");
if (dcScriptNs === beforeHw) console.warn('warn: Season Hardware photo field not patched');

const beforeHwTpl = xdcNs;
xdcNs = xdcNs.replace(
  '>{{ a.label }}</div>',
  '>{{ a.label }}</div><sc-if value="{{ a.photo }}"><span style="float:right;width:46px;height:60px;'
    + 'border-radius:6px;margin:-2px 0 6px 10px;background-image:url({{ a.photo }});background-size:cover;'
    + 'background-position:center top;box-shadow:inset 0 0 0 1px rgba(255,255,255,.1)"></span></sc-if>');
if (xdcNs === beforeHwTpl) console.warn('warn: Season Hardware photo element not patched');

// (9) Remove EVERY conference-accent bar (the colored sliver on the LEFT of each team
// pill) AND the pill "frame box". The accent bars come in several widths (5/6/8px) and
// field names (.accent, .wAccent, .lAccent, .champAccent, .schoolAccent) across the
// standings/coaches/h2h pills AND the bracket/champion/draft pills — match them all.
// The frame box (rounded corners + 1px inset white outline) wrapped every pill; dropping
// it lets the franchise logo sit bare, like the franchise logos in the other home messages.
const beforeAccent = xdcNs;
xdcNs = xdcNs
  .replace(/<span style="width:\d+px;flex:none;background:var\(--border-strong\);background:\{\{[^}]+\}\};"><\/span>/g, '')
  .split('border-radius:5px;overflow:hidden;box-shadow:inset 0 0 0 1px rgba(255,255,255,.07);').join('');
if (xdcNs === beforeAccent) console.warn('warn: team-pill accent bars / frame not found to remove');
else console.log('  removed conference-accent bars + pill frame boxes');

// (10) FAMILY-2 pills -> franchise logos: the playoff BRACKET matchup rows (g.w/g.l),
// the CHAMPIONSHIP (bracket.final.w/l), the CHAMPION BANNER (season.champ), and the H2H
// note cards (n.a/n.b) use camelCase/dotted fields the Family-1 logo regex didn't match,
// so they still showed a team-color abbreviation chip. Add a logo field to each builder
// (all source from a T[fid] team object), then swap the chip for a logo sized to context.
const beforeFam2Build = dcScriptNs;
dcScriptNs = dcScriptNs
  // bracket per-round game() builder
  .replace('wAbbr: T[by[w].abbr].abbr,', 'wAbbr: T[by[w].abbr].abbr, wLogo: T[by[w].abbr].logo,')
  .replace('lAbbr: T[by[l].abbr].abbr,', 'lAbbr: T[by[l].abbr].abbr, lLogo: T[by[l].abbr].logo,')
  // championship final object
  .replace('wAbbr: T[S.champion].abbr,', 'wAbbr: T[S.champion].abbr, wLogo: T[S.champion].logo,')
  .replace('lAbbr: T[S.runnerUp].abbr,', 'lAbbr: T[S.runnerUp].abbr, lLogo: T[S.runnerUp].logo,')
  // champion banner
  .replace('champAbbr: T[S.champion].abbr,', 'champAbbr: T[S.champion].abbr, champLogo: T[S.champion].logo,');
if (dcScriptNs === beforeFam2Build) console.warn('warn: Family-2 builder logo fields not patched');
// (notePill already carries logo via the patch-5 SCRIPT pass -> n.a.logo / n.b.logo)

const fam2 = [
  ['g.wColor', 'g.wTxt', 'g.wAbbr', 'g.wLogo', 18, 72],
  ['g.lColor', 'g.lTxt', 'g.lAbbr', 'g.lLogo', 18, 72],
  ['bracket.final.wColor', 'bracket.final.wTxt', 'bracket.final.wAbbr', 'bracket.final.wLogo', 20, 80],
  ['bracket.final.lColor', 'bracket.final.lTxt', 'bracket.final.lAbbr', 'bracket.final.lLogo', 20, 80],
  ['season.champColor', 'season.champTxt', 'season.champAbbr', 'season.champLogo', 44, 160],
  ['n.a.color', 'n.a.txt', 'n.a.abbr', 'n.a.logo', 18, 72],
  ['n.b.color', 'n.b.txt', 'n.b.abbr', 'n.b.logo', 18, 72]
];
let fam2n = 0;
fam2.forEach(function (f) {
  const chip = 'background:{{ ' + f[0] + ' }};color:var(--fg-primary);color:{{ ' + f[1] + ' }};">{{ ' + f[2] + ' }}</span>';
  const repl = 'background:transparent;padding:0;">' + almLogoSpan(f[3], f[4], f[5]) + '</span>';
  const before = xdcNs;
  xdcNs = xdcNs.split(chip).join(repl);
  if (xdcNs === before) console.warn('warn: Family-2 chip not swapped: ' + f[2]);
  else fam2n++;
});
console.log('  swapped ' + fam2n + '/' + fam2.length + ' bracket/champion/note chips for logos');

// (12) STAT SCATTER icon -> most-recent SQUARE logo. The universal logo rollout made the
// scatter marker show the wide ripped-pill logo; a scatter plot reads better with a compact
// SQUARE icon. Carry squareLogo onto the All-Time row + the scatter point (feed supplies
// teams[fid].squareLogo from Almanac_Teams' latest SquareLogo), then swap the scatter's logo
// box to a 22x22 square using p.squareLogo (falls back to the wide logo if no square set).
const beforeScatter = dcScriptNs;
dcScriptNs = dcScriptNs
  .replace('key: k, abbr: t.abbr, logo: t.logo,', 'key: k, abbr: t.abbr, logo: t.logo, squareLogo: t.squareLogo,')
  .replace('abbr: r.abbr, logo: r.logo, color: r.color, txt: r.txt, accent: r.accent,',
           'abbr: r.abbr, logo: r.logo, squareLogo: r.squareLogo || r.logo, color: r.color, txt: r.txt, accent: r.accent,');
if (dcScriptNs === beforeScatter) console.warn('warn: scatter squareLogo fields not patched');

// p.logo appears twice (scatter + record-book parts, both positioned with p.top); the
// scatter marker is the one whose wrapper ends `top:{{ p.top }};">` (the other continues
// `;background...`). Split there and patch only the scatter's (first) logo box.
const scParts = xdcNs.split('top:{{ p.top }};">');
if (scParts.length === 2) {
  const beforeScBox = scParts[1];
  scParts[1] = scParts[1].replace(
    'height:22px;width:92px;max-width:100%;vertical-align:middle;background-image:url({{ p.logo }})',
    'height:22px;width:22px;max-width:100%;vertical-align:middle;background-image:url({{ p.squareLogo }})');
  if (scParts[1] === beforeScBox) console.warn('warn: scatter logo box not swapped to square');
  else console.log('  stat scatter icon -> square logo');
  xdcNs = scParts.join('top:{{ p.top }};">');
} else {
  console.warn('warn: scatter marker (top:{{ p.top }};">) not found/unique');
}

// (13) H2H SERIES PANEL -> REAL games + logos + tighter layout. The baked panel
// FABRICATED the per-game scores/dates with a seeded RNG (the feed only had aggregate
// H2H). The feed now ships a flat real-games list (D.games: "year|wk|wFID|lFID|wS|lS"),
// so (a) replace the RNG block with a real filter for the selected pair, (b) add the two
// teams' logos to each game row, (c) rebuild the row so the winner-logo / score / loser-logo
// sit together (the old grid put a flexible spacer BETWEEN them -> "icons far apart").
const beforeSeriesData = dcScriptNs;
dcScriptNs = dcScriptNs.replace(
  /const ii = D\.order\.indexOf\(sa\)[\s\S]*?const lead2 =/,
  'const games = (D.games || []).map(function (s) { var p = String(s).split("|"); return { year: +p[0], week: +p[1], w: p[2], l: p[3], ws: +p[4], ls: +p[5] }; })'
    + '.filter(function (gg) { return (gg.w === sa && gg.l === sb) || (gg.w === sb && gg.l === sa); })'
    + '.sort(function (x, y) { return (x.year - y.year) || (x.week - y.week); })'
    + '.map(function (gg) { var winA = gg.w === sa; return { year: gg.year, week: gg.week, winA: winA, winner: gg.w, loser: gg.l, ws: gg.ws, ls: gg.ls, winRank: null, loseRank: null }; });\n'
    + '      const lead2 =');
if (dcScriptNs === beforeSeriesData) console.warn('warn: H2H series real-games block not patched');

// add each game's winner/loser LOGO to the series row objects
const beforeSeriesLogo = dcScriptNs;
dcScriptNs = dcScriptNs.replace(
  'winAbbr: T[g.winner].abbr, loseAbbr: T[g.loser].abbr,',
  'winLogo: T[g.winner].logo, loseLogo: T[g.loser].logo, winAbbr: T[g.winner].abbr, loseAbbr: T[g.loser].abbr,');
if (dcScriptNs === beforeSeriesLogo) console.warn('warn: H2H series logo fields not patched');

// rebuild the game row: year | Wk | [winLogo] score [loseLogo] grouped | (spacer) | W/L
const seriesRow = '<div style="display:grid;grid-template-columns:52px 48px auto auto auto 1fr auto;gap:10px;align-items:center;padding:9px 0;border-bottom:1px solid rgba(42,42,42,.45);">'
  + '<span style="font-family:&quot;Saira Condensed&quot;, &quot;Oswald&quot;, &quot;Bebas Neue&quot;, system-ui, sans-serif;font-weight:700;font-size:14px;color:var(--fg-secondary);" class="cffb-num">{{ g.year }}</span>'
  + '<span style="font:600 10px/1 &quot;Inter&quot;, system-ui, -apple-system, sans-serif;letter-spacing:.06em;text-transform:uppercase;color:var(--fg-tertiary);" class="cffb-num">Wk {{ g.week }}</span>'
  + almLogoSpan('g.winLogo', 20, 80)
  + '<span style="font-family:&quot;Saira Condensed&quot;, &quot;Oswald&quot;, &quot;Bebas Neue&quot;, system-ui, sans-serif;font-weight:700;font-size:15px;text-align:center;white-space:nowrap;" class="cffb-num">{{ g.score }}</span>'
  + '<span style="opacity:.6;display:inline-flex;align-items:center">' + almLogoSpan('g.loseLogo', 20, 80) + '</span>'
  + '<span></span>'
  + '<span style="text-align:right;font-family:&quot;Saira Condensed&quot;, &quot;Oswald&quot;, &quot;Bebas Neue&quot;, system-ui, sans-serif;font-weight:700;font-size:13px;color:var(--fg-tertiary);color:{{ g.resColor }};">{{ g.res }}</span>'
  + '</div>';
const beforeSeriesTpl = xdcNs;
xdcNs = xdcNs.replace(
  /<div style="display:grid;grid-template-columns:48px 52px 34px auto minmax\(0,1fr\) auto 34px 34px;[\s\S]*?<\/div>/,
  seriesRow);
if (xdcNs === beforeSeriesTpl) console.warn('warn: H2H series row template not patched');
else console.log('  H2H series panel -> real games + logos + tight layout');

// (14) DRAFT PICKS -> one row per PLAYER with the schools that drafted them shown as
// square-logo circles (like the Player Awards NFL-Draft module), instead of one row per
// pick (a 12-copy league repeats each player up to 12x). GROUP the picks by player, collect
// a `schools` list per player, and render each school as a 22px circle (square logo).
const beforeDraftGroup = dcScriptNs;
dcScriptNs = dcScriptNs.replace(
  /const draftShown = DP\.filter\([\s\S]*?\}\)\);/,
  'const draftShown = (function () {'
    + ' var gm = {};'
    + ' DP.filter(function (p) { return draftRound === "ALL" || p.round === draftRound; }).forEach(function (p) {'
    + '   var key = p.year + "|" + p.round + "|" + p.pick + "|" + p.player;'
    + '   var grp = gm[key] || (gm[key] = { year: p.year, round: "R" + p.round, pick: "#" + p.pick, player: p.player, pos: p.pos,'
    + '     posBg: (posColors[p.pos] || ["#2A2A2A"])[0], posTxt: (posColors[p.pos] || [, "#F5F5F5"])[1], nfl: p.nfl,'
    + '     roundColor: roundColors[p.round] || "var(--fg-secondary)", yearNum: p.year, roundNum: p.round,'
    + '     orderNum: (9999 - p.year) * 1000 + p.pick, schools: [] });'
    + '   grp.schools.push({ abbr: p.school, name: p.schoolName, color: p.schoolColor || "#2A2A2A", txt: p.schoolTxt || "#F5F5F5", squareLogo: p.schoolSquareLogo || p.schoolLogo || "" });'
    + ' });'
    + ' return Object.keys(gm).map(function (k) { return gm[k]; });'
    + ' })();');
if (dcScriptNs === beforeDraftGroup) console.warn('warn: draft grouping not patched');

// The School column now holds multiple logos — relabel + make it non-sortable.
dcScriptNs = dcScriptNs.replace("{ label: 'School', key: 'schoolName', dir: 1 },", "{ label: 'Schools' },");

// Replace the single-school pill cell with wrapped square-logo circles (one per school).
const beforeDraftCell = xdcNs;
xdcNs = xdcNs.replace(
  '<span style="display:flex;align-items:center;gap:8px;min-width:0;"><span style="display:inline-flex;align-items:stretch;flex:none;width:max-content;height:26px;"><span style="display:flex;align-items:center;padding:0 8px;font-family:&quot;Saira Condensed&quot;, &quot;Oswald&quot;, &quot;Bebas Neue&quot;, system-ui, sans-serif;font-weight:700;font-size:12px;letter-spacing:.02em;white-space:nowrap;background:var(--border-strong);background:{{ d.schoolColor }};color:var(--fg-primary);color:{{ d.schoolTxt }};">{{ d.school }}</span></span></span>',
  '<span style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;min-width:0;">'
    + '<sc-for list="{{ d.schools }}" as="s" hint-placeholder-count="4">'
    + '<span title="Filter by {{ s.name }}" sc-camel-on-click="{{ s.onSelect }}" style="width:22px;height:22px;flex:none;border-radius:50%;cursor:pointer;background:var(--border-strong);background:{{ s.color }};background-image:url({{ s.squareLogo }});background-size:cover;background-position:center;box-shadow:inset 0 0 0 1px rgba(255,255,255,.14)"></span>'
    + '</sc-for></span>');
if (xdcNs === beforeDraftCell) console.warn('warn: draft School cell not patched to circles');
else console.log('  draft picks grouped by player + school square-logo circles');

// (15) DRAFT filters: round-tab counts = UNIQUE PLAYERS (not total picks); add a YEAR
// filter; clicking a school circle filters to that team's picks (toggle). Replaces the
// whole builder head (draftRound..draftShown) with year+team+round filtering, unique
// counts, a draftYearTabs list, a team-filter indicator, and per-school onSelect handlers.
const beforeDraftBuild = dcScriptNs;
dcScriptNs = dcScriptNs.replace(
  /const draftRound = this\.state\.draftRound[\s\S]*?\}\)\(\);/,
  "const draftRound = this.state.draftRound || 'ALL';\n"
  + "      const draftYear = this.state.draftYear || 'ALL';\n"
  + "      const draftTeam = this.state.draftTeam || 'ALL';\n"
  + "      const roundColors = { 1: 'var(--gold)', 2: 'var(--fg-primary)', 3: 'var(--fg-primary)', 4: 'var(--fg-secondary)', 5: 'var(--fg-secondary)' };\n"
  + "      const dKey = (p) => p.year + '|' + p.round + '|' + p.pick + '|' + p.player;\n"
  + "      const dUniq = (arr) => { var s = {}; arr.forEach((p) => { s[dKey(p)] = 1; }); return Object.keys(s).length; };\n"
  + "      const dpYear = DP.filter((p) => draftYear === 'ALL' || String(p.year) === String(draftYear));\n"
  + "      const dpYT = dpYear.filter((p) => draftTeam === 'ALL' || String(p.fid) === String(draftTeam));\n"
  + "      const draftRoundTabs = [['ALL', 'All rounds', dUniq(dpYT)]].concat([1, 2, 3, 4, 5].map((r) => [r, 'Round ' + r, dUniq(dpYT.filter((p) => p.round === r))])).map((a) => ({\n"
  + "        label: a[1], count: a[2],\n"
  + "        activeStyle: a[0] === draftRound ? 'background:var(--bg-surface-elev);border:1px solid var(--border-strong);color:var(--fg-primary);' : '',\n"
  + "        countColor: a[0] === draftRound ? 'color:var(--gold);' : '',\n"
  + "        onSelect: () => this.setState({ draftRound: a[0] }),\n"
  + "      }));\n"
  + "      var dYears = {}; DP.forEach((p) => { dYears[p.year] = 1; });\n"
  + "      const draftYearTabs = [['ALL', 'All years']].concat(Object.keys(dYears).map(Number).sort((x, y) => y - x).map((y) => [y, String(y)])).map((a) => ({\n"
  + "        label: a[1],\n"
  + "        activeStyle: String(a[0]) === String(draftYear) ? 'background:var(--bg-surface-elev);border:1px solid var(--border-strong);color:var(--fg-primary);' : '',\n"
  + "        onSelect: () => this.setState({ draftYear: a[0] }),\n"
  + "      }));\n"
  + "      const draftTeamActive = draftTeam !== 'ALL';\n"
  + "      const draftTeamLabel = draftTeamActive ? ((T[draftTeam] || {}).abbr || draftTeam) : '';\n"
  + "      const clearDraftTeam = () => this.setState({ draftTeam: 'ALL' });\n"
  + "      const dpVis = dpYT.filter((p) => draftRound === 'ALL' || p.round === draftRound);\n"
  + "      const draftShown = (() => { var gm = {}; dpVis.forEach((p) => {\n"
  + "          var key = dKey(p);\n"
  + "          var grp = gm[key] || (gm[key] = { year: p.year, round: 'R' + p.round, pick: '#' + p.pick, player: p.player, pos: p.pos,\n"
  + "            posBg: (posColors[p.pos] || ['#2A2A2A'])[0], posTxt: (posColors[p.pos] || [, '#F5F5F5'])[1], nfl: p.nfl,\n"
  + "            roundColor: roundColors[p.round] || 'var(--fg-secondary)', yearNum: p.year, roundNum: p.round,\n"
  + "            orderNum: (9999 - p.year) * 1000 + p.pick, schools: [] });\n"
  + "          grp.schools.push({ abbr: p.school, name: p.schoolName, color: p.schoolColor || '#2A2A2A', txt: p.schoolTxt || '#F5F5F5', squareLogo: p.schoolSquareLogo || p.schoolLogo || '', onSelect: () => this.setState({ draftTeam: draftTeam === String(p.fid) ? 'ALL' : String(p.fid) }) });\n"
  + "        }); return Object.keys(gm).map((k) => gm[k]); })();");
if (dcScriptNs === beforeDraftBuild) console.warn('warn: draft filters builder not patched');
else console.log('  draft filters: unique-player counts + year filter + team click-to-filter');

// (16) Insert the YEAR-tabs row + active-team-filter clear chip above the round tabs.
const beforeDraftYearTpl = xdcNs;
xdcNs = xdcNs.replace(
  '<sc-if value="{{ vDraft }}" hint-placeholder-val="{{ false }}">',
  '<sc-if value="{{ vDraft }}" hint-placeholder-val="{{ false }}">'
    + '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:10px;">'
    + '<sc-for list="{{ draftYearTabs }}" as="y" hint-placeholder-count="4">'
    + '<button sc-camel-on-click="{{ y.onSelect }}" style="cursor:pointer;padding:7px 12px;border-radius:4px;background:var(--bg-surface);border:1px solid var(--border);color:var(--fg-secondary);font-family:&quot;Saira Condensed&quot;, &quot;Oswald&quot;, &quot;Bebas Neue&quot;, system-ui, sans-serif;font-weight:700;font-size:12px;letter-spacing:.03em;text-transform:uppercase;{{ y.activeStyle }};" style-hover="color:var(--fg-primary)">{{ y.label }}</button>'
    + '</sc-for>'
    + '<sc-if value="{{ draftTeamActive }}">'
    + '<button sc-camel-on-click="{{ clearDraftTeam }}" style="cursor:pointer;padding:7px 12px;border-radius:4px;background:rgba(201,162,39,.12);border:1px solid rgba(201,162,39,.5);color:var(--gold);font-family:&quot;Inter&quot;, system-ui, -apple-system, sans-serif;font-weight:700;font-size:11px;letter-spacing:.04em;text-transform:uppercase;">Team: {{ draftTeamLabel }} &#10005;</button>'
    + '</sc-if>'
    + '</div>');
if (xdcNs === beforeDraftYearTpl) console.warn('warn: draft year-tabs row not inserted');

// (17) Expose the new draft vars via the render's RETURN object + the pre-data placeholder
// (the template can only read vars present there; otherwise the year sc-for renders nothing).
const beforeDraftReturn = dcScriptNs;
dcScriptNs = dcScriptNs
  .replace('draftRoundTabs, draftNotes,',
           'draftRoundTabs, draftYearTabs, draftTeamActive, draftTeamLabel, clearDraftTeam, draftNotes,')
  .replace('draftRoundTabs: [], draftNotes: [],',
           'draftRoundTabs: [], draftYearTabs: [], draftTeamActive: false, draftTeamLabel: "", clearDraftTeam: () => {}, draftNotes: [],');
if (dcScriptNs === beforeDraftReturn) console.warn('warn: draft return/placeholder vars not added');

// (18) Drop the redundant team NAME text (keep the logo) in three spots — the franchise
// logo already identifies the team: (a) Playoff Bracket matchups + first-round byes — empty
// the name text but keep its flex spacer so seed/score stay right-aligned; (b) Conference
// Standings + (c) Big-Game records — remove the name span entirely (logo-only cell/column).
const beforeDropNames = xdcNs;
xdcNs = xdcNs
  .split('{{ g.wName }}').join('')
  .split('{{ g.lName }}').join('')
  .split('{{ bracket.final.wName }}').join('')
  .split('{{ bracket.final.lName }}').join('')
  // byes: empty the name, keep the flex:1 spacer
  .replace('text-overflow:ellipsis;">{{ b.name }}</span>', 'text-overflow:ellipsis;"></span>')
  // conference standings: remove the name span (tag + logo remain)
  .replace('<span style="display:block;font-family:&quot;Saira Condensed&quot;, &quot;Oswald&quot;, &quot;Bebas Neue&quot;, system-ui, sans-serif;font-weight:700;font-size:15px;line-height:1.1;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">{{ r.name }}</span>', '')
  // big-game records: remove the name span (logo-only)
  .replace('<span class="alm-m-hide" style="min-width:0;font-family:&quot;Saira Condensed&quot;, &quot;Oswald&quot;, &quot;Bebas Neue&quot;, system-ui, sans-serif;font-weight:700;font-size:16px;line-height:1.05;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">{{ r.name }}</span>', '');
if (xdcNs === beforeDropNames) console.warn('warn: drop-team-names not applied');
else console.log('  dropped team names (bracket / conf standings / big games)');

// (19) RECRUITING-$ PAYOUTS -> real league structure. The baked model paid champion/
// runner-up/top-6/conf-finish. Replace with: a Top-25 RANKING payout from an explicit per-rank
// table (RP.rankTable[finalRank-1] $, $0 beyond #25; standings index i is the final national
// rank) that fills the "finish" bucket, plus CONFERENCE payouts into "conf" — confGame $ for
// every team that played in a conf championship game + confTitle $ for each conference winner
// (both from the feed's per-season confGamers/confChamps, derived from Round==="CCG" games).
const beforePayout = dcScriptNs;
dcScriptNs = dcScriptNs.replace(
  /if \(k === sn\.champion\) p\.finish \+= RP\.champion \|\| 0;[\s\S]*?if \(cs && cs\.confFinish === 1\) p\.conf \+= RP\.confTitle \|\| 0;/,
  'var rnk = i + 1, rtab = RP.rankTable || [];\n'
  + '        if (rnk >= 1 && rnk <= rtab.length) p.finish += rtab[rnk - 1] || 0;\n'
  + '        if ((sn.confGamers || []).indexOf(k) >= 0) p.conf += RP.confGame || 0;\n'
  + '        if ((sn.confChamps || []).indexOf(k) >= 0) p.conf += RP.confTitle || 0;');
if (dcScriptNs === beforePayout) console.warn('warn: payout computation not patched');

// Relabel the payout column "Finish" -> "Ranking" (it is now the Top-25 ranking payout).
dcScriptNs = dcScriptNs.replace("{ label: 'Finish', key: 'finishNum', align: 'right' }", "{ label: 'Ranking', key: 'finishNum', align: 'right' }");
if (dcScriptNs !== beforePayout) console.log('  recruiting-$ payouts -> ranking + conference structure');

// (20) HONORS BY FRANCHISE table: the franchise logo already identifies the team, so drop
// the redundant team-NAME column and move the "Franchise" header over the pill (logo) column.
// (a) ledgerCols: remove the empty leading header so "Franchise" becomes the first (pill) col.
const beforeLedgerCols = dcScriptNs;
dcScriptNs = dcScriptNs.replace("{}, { label: 'Franchise', key: 'name', dir: 1 },", "{ label: 'Franchise', key: 'name', dir: 1 },");
if (dcScriptNs === beforeLedgerCols) console.warn('warn: Honors-by-Franchise ledgerCols not patched');
// (b) drop the 78px pill column from the grid (the name column, now flexible, becomes the pill
// column) — appears 3x (all-conf span header, column header, body row).
const beforeLedgerGrid = xdcNs;
xdcNs = xdcNs.split('78px minmax(120px,1fr) 62px 62px 62px 62px 64px 64px 64px 66px')
             .join('minmax(120px,1fr) 62px 62px 62px 62px 64px 64px 64px 66px');
// (c) the "All-Conference" span-header spanned cols 7-9; after dropping a column it is 6-8.
xdcNs = xdcNs.replace('grid-column:7 / span 3', 'grid-column:6 / span 3');
// (d) remove the team-name span from the body row (logo-only, like patch #18).
xdcNs = xdcNs.replace('<span style="font-family:&quot;Saira Condensed&quot;, &quot;Oswald&quot;, &quot;Bebas Neue&quot;, system-ui, sans-serif;font-weight:700;font-size:16px;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">{{ l.name }}</span>', '');
if (xdcNs === beforeLedgerGrid) console.warn('warn: Honors-by-Franchise grid/name not patched');
else console.log('  Honors by Franchise -> franchise header over pill, team name dropped');

// (21) ALL-CONFERENCE (all-America) cards: (a) show the team's FRANCHISE LOGO instead of a
// tiny abbr-text pill (the #5 logo rollout only matched `.abbr`, but slot() uses `.team`), and
// (b) show each player's MFL profile photo. The feed now appends the headshot as the 4th
// element of each all-conf tuple; slot() surfaces it as `.photo` (and the team logo as `.logo`).
const beforeSlot = dcScriptNs;
dcScriptNs = dcScriptNs
  .replace("team: tm ? tm.abbr : p[2], posBg: pc[0]", "team: tm ? tm.abbr : p[2], logo: tm ? tm.logo : '', photo: p[3] || '', posBg: pc[0]")
  .replace("team: '', posBg: '#2A2A2A'", "team: '', logo: '', photo: '', posBg: '#2A2A2A'");
if (dcScriptNs === beforeSlot) console.warn('warn: all-conference slot() logo/photo fields not patched');
// (a) swap each slot's abbr-text pill for the franchise logo (8 position cells). The accent
// bar + a frame box were already stripped by patch #9, so match the bare wrapper + color span.
const aaPillRe = /<span style="display:inline-flex;align-items:stretch;height:20px;[^"]*"><span style="[^"]*\{\{ (a\.\w+)\.color \}\};color:[^"]*\{\{ \1\.txt \}\};">\{\{ \1\.team \}\}<\/span><\/span>/g;
const aaPillCount = (xdcNs.match(aaPillRe) || []).length;
xdcNs = xdcNs.replace(aaPillRe, function (m, f) { return almLogoSpan(f + '.logo', 18, 72); });
if (aaPillCount !== 8) console.warn('warn: all-conference logo pills matched ' + aaPillCount + ' (expected 8)');
// (b) float each player's headshot above the position badge (sc-if hides it when no MFL photo).
const aaPosRe = /<span style="font-family:&quot;Saira Condensed&quot;[^"]*font-size:10px;letter-spacing:\.06em;padding:2px 6px;border-radius:2px;background:var\(--border-strong\);background:\{\{ (a\.\w+)\.posBg \}\};color:var\(--fg-primary\);color:\{\{ \1\.posTxt \}\};">\{\{ \1\.pos \}\}<\/span>/g;
const aaPosCount = (xdcNs.match(aaPosRe) || []).length;
xdcNs = xdcNs.replace(aaPosRe, function (m, f) {
  return '<sc-if value="{{ ' + f + '.photo }}"><span style="width:42px;height:42px;border-radius:50%;'
    + 'background-image:url({{ ' + f + '.photo }});background-size:cover;background-position:center top;'
    + 'box-shadow:inset 0 0 0 1px rgba(255,255,255,.14);"></span></sc-if>' + m;
});
if (aaPosCount !== 8) console.warn('warn: all-conference player photos matched ' + aaPosCount + ' (expected 8)');
else console.log('  all-conference cards -> franchise logos + player photos');

// (22) DRAFT PICKS: show each drafted player's MFL profile photo next to their name. The feed
// now carries pick.photo; thread it into the grouped row object and the player cell (kept as a
// single grid item so the draft grid columns stay aligned).
dcScriptNs = dcScriptNs.replace(
  "pick: '#' + p.pick, player: p.player, pos: p.pos,\n            posBg:",
  "pick: '#' + p.pick, player: p.player, pos: p.pos, photo: p.photo || '',\n            posBg:");
const beforeDraftPhoto = xdcNs;
xdcNs = xdcNs.replace(
  '<span class="alm-m-wrap" style="font-family:&quot;Saira Condensed&quot;, &quot;Oswald&quot;, &quot;Bebas Neue&quot;, system-ui, sans-serif;font-weight:700;font-size:18px;line-height:1.05;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">{{ d.player }}</span>',
  '<span class="alm-m-wrap" style="display:flex;align-items:center;gap:8px;min-width:0;">'
    + '<sc-if value="{{ d.photo }}"><span style="width:28px;height:28px;flex:none;border-radius:50%;'
    + 'background-image:url({{ d.photo }});background-size:cover;background-position:center top;'
    + 'box-shadow:inset 0 0 0 1px rgba(255,255,255,.14)"></span></sc-if>'
    + '<span style="font-family:&quot;Saira Condensed&quot;, &quot;Oswald&quot;, &quot;Bebas Neue&quot;, system-ui, sans-serif;font-weight:700;font-size:18px;line-height:1.05;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;">{{ d.player }}</span>'
    + '</span>');
if (xdcNs === beforeDraftPhoto) console.warn('warn: draft player photo not patched');
else console.log('  draft picks -> player headshots');

// (23) HONORS national-award top strip (honorRows): (a) the team pill was turned into a logo
// box by patch #5, but this builder sets `abbr` via a ternary so patch #5's script pass never
// added a `logo` field -> the box rendered EMPTY. Supply `logo` (fixes the empty box) and the
// winner's MFL `photo`. (b) float the player's headshot next to the name (like the all-America
// cards + Schools Season Hardware). The cell `a` is [player, pos, fid, detail, photo].
const beforeHonorsStrip = dcScriptNs;
dcScriptNs = dcScriptNs.replace(
  "nameColor: gold ? 'var(--gold)' : 'var(--fg-primary)', abbr: tm ? tm.abbr : a[2], color: tm ? tm.color : '#2A2A2A'",
  "nameColor: gold ? 'var(--gold)' : 'var(--fg-primary)', logo: tm ? tm.logo : '', photo: a[4] || '', abbr: tm ? tm.abbr : a[2], color: tm ? tm.color : '#2A2A2A'");
if (dcScriptNs === beforeHonorsStrip) console.warn('warn: honors-strip logo/photo fields not patched');
const beforeHonorsTpl = xdcNs;
xdcNs = xdcNs.replace(
  '<span style="display:block;font-family:&quot;Saira Condensed&quot;, &quot;Oswald&quot;, &quot;Bebas Neue&quot;, system-ui, sans-serif;font-weight:700;font-size:16px;line-height:1.1;text-transform:uppercase;color:var(--fg-primary);color:{{ c.nameColor }};">{{ c.name }}</span>',
  '<span style="display:flex;align-items:center;gap:8px;min-width:0;">'
    + '<sc-if value="{{ c.photo }}"><span style="width:34px;height:34px;flex:none;border-radius:50%;'
    + 'background-image:url({{ c.photo }});background-size:cover;background-position:center top;'
    + 'box-shadow:inset 0 0 0 1px rgba(255,255,255,.14)"></span></sc-if>'
    + '<span style="display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:&quot;Saira Condensed&quot;, &quot;Oswald&quot;, &quot;Bebas Neue&quot;, system-ui, sans-serif;font-weight:700;font-size:16px;line-height:1.1;text-transform:uppercase;color:var(--fg-primary);color:{{ c.nameColor }};">{{ c.name }}</span>'
    + '</span>');
if (xdcNs === beforeHonorsTpl) console.warn('warn: honors-strip player photo element not patched');
else console.log('  honors national strip -> team logo fixed + player photos');

// ---------------------------------------------------------------------------
// Live data adapter (replaces the baked data <script src=UUID> blocks).
// ---------------------------------------------------------------------------

const dataLive = read(DATA_LIVE_PATH).replace(/__WEBAPP_URL__/g, WEBAPP_URL);

// ---------------------------------------------------------------------------
// Strip the global reset from the design-system CSS so it can't leak onto MFL
// chrome (identical treatment to the other CFFB builds).
// ---------------------------------------------------------------------------

const safeCss = css
  .replace(/\*\s*,\s*\*::before\s*,\s*\*::after\s*\{[^}]*\}/g, '')
  .replace(/\bhtml\s*,\s*body\s*\{[^}]*\}/g, '')
  .replace(/(^|\n)\s*body\s*\{[^}]*\}/g, '$1')
  .replace(/(^|\n)\s*a\s*\{[^}]*\}/g, '$1')
  .replace(/(^|\n)\s*a:hover\s*\{[^}]*\}/g, '$1');

// Hide the raw DesignSync source element: the runtime reads <x-dc>'s innerHTML
// as the template, then renders the live component into a SEPARATE sibling
// #dc-root. The bundler export hid <x-dc> via page chrome we don't inline, so
// without this rule the raw {{ }} template is visible above the render (and is
// ALL you see before data loads). Hidden elements' innerHTML is still readable,
// so the runtime is unaffected.
const extraCss = [
  NS_TAG + '{display:none !important}',
  '.cffb-boot{padding:40px;text-align:center;color:var(--fg-secondary,#9A9A96);font-family:var(--font-body,sans-serif)}',
  // (3) Long cumulative all-play records (e.g. 6834-5621) were wrapping to two
  // lines and breaking row alignment in the All-Time table. Keep numeric cells on
  // one line; tabular figures keep columns tidy.
  '.cffb-num{white-space:nowrap;font-variant-numeric:tabular-nums}'
].join('\n');

// ---------------------------------------------------------------------------
// Executable boot. Mirrors build-player-awards.js: guarded IIFE, shares one React
// runtime across CFFB widgets via window.__cffbReactPromise, then runs the inlined
// dc-runtime (which finds our <x-dc> and mounts it). The live adapter kicks off
// the feed fetch; the component polls for the globals and re-renders.
// ---------------------------------------------------------------------------

const bootScript = [
  '(function () {',
  '  if (window.__cffbAlmanacBooted) return;',
  '  window.__cffbAlmanacBooted = true;',
  '  window.__resources = true;',   // skip the runtime's self re-fetch of location.href
  '  function __almData() {',
  dataLive,
  '  }',
  '  function __almRuntime() {',
  runtime,
  '  }',
  '  try { __almData(); } catch (e) { console.error("[CFFB Almanac] data adapter error:", e); }',
  // Await the feed BEFORE mounting: the component reads window.CFFB_ALMANAC at
  // compile time, so (unlike the original bundler, which set the data globals
  // synchronously) we must have data in place first — otherwise it compiles
  // against undefined data and shows the raw {{ }} template. The adapter sets
  // safe placeholders on failure, so this always resolves.
  '  var dataReady = (window.__loadAlmanac ? window.__loadAlmanac() : Promise.resolve()).catch(function () {});',
  '  var RV = "18.3.1";',
  '  function ready() { return window.React && window.ReactDOM && window.ReactDOM.createRoot; }',
  '  var reactReady = ready() ? Promise.resolve() : (window.__cffbReactPromise = window.__cffbReactPromise || new Promise(function (resolve) {',
  '    function load(src, cb) { var s = document.createElement("script"); s.src = src; s.crossOrigin = "anonymous"; s.onload = cb; s.onerror = cb; document.head.appendChild(s); }',
  '    load("https://unpkg.com/react@" + RV + "/umd/react.production.min.js", function () {',
  '      load("https://unpkg.com/react-dom@" + RV + "/umd/react-dom.production.min.js", resolve);',
  '    });',
  '  }));',
  '  Promise.all([reactReady, dataReady]).then(__almRuntime);',
  '})();'
].join('\n');

// ---------------------------------------------------------------------------
// Base64-wrap the boot. MFL's message editor mangles large inline JS that
// contains HTML-looking sequences — the dc-runtime has a literal `<!--` (inside
// its HTML-comment RegExp) which MFL's sanitizer reads as a real comment and
// "balances" by injecting <div>/</script>/comment tags, corrupting the script
// ("Unexpected token '<'" on execute). A base64 payload has ZERO characters MFL
// can mistake for HTML (only [A-Za-z0-9+/=], one line, no spaces), so there's
// nothing to mangle. A tiny loader decodes it (UTF-8 safe) and runs it via a
// created <script> element — no eval (CSP-safe). The loader itself is written to
// avoid any '<', '&', or comment sequences.
const bootB64 = Buffer.from(bootScript, 'utf8').toString('base64');
const bootLoader = '<script>(function(){'
  + 'var b="' + bootB64 + '";'
  + 'var s=document.createElement("script");'
  + 's.textContent=new TextDecoder("utf-8").decode(Uint8Array.from(atob(b),function(c){return c.charCodeAt(0);}));'
  + '(document.head||document.documentElement).appendChild(s);'
  + '})();</script>';

// ---------------------------------------------------------------------------
// Assemble fragment (no <html>/<head>/<body> — embedded in MFL's own page).
// The static <x-dc> + dc-script must precede the boot so querySelector finds them.
// ---------------------------------------------------------------------------

let out = [
  '<style>',
  safeCss,
  extraCss,
  '</style>',
  xdcNs,
  dcScriptNs,
  bootLoader
].join('\n');

// Strip HTML comments (saves bytes; also removes any tag names hiding in comments
// before the banned-tag check).
out = out.replace(/<!--[\s\S]*?-->\s*/g, '');

// ---------------------------------------------------------------------------
// Hero banner: the component's .alm-hero-bg references a bundler PNG (~1.3 MB,
// 1400x800) by UUID. Recompress it to a JPEG data URI so the hero renders
// without blowing the 768 KB limit; if sharp is unavailable, drop the image
// (hero keeps its background color — no broken ref). Mirrors build-player-awards.
// ---------------------------------------------------------------------------

main().catch((e) => { console.error(e); process.exit(1); });

async function main() {
  const uuidRe = /url\((["']?)([0-9a-f]{8}-[0-9a-f-]+)\1\)/g;
  const refs = [];
  let m;
  while ((m = uuidRe.exec(out)) !== null) refs.push(m[2]);

  for (const uuid of Array.from(new Set(refs))) {
    const entry = manifest[uuid];
    let replacement = 'none'; // drop the image if we can't process it
    if (entry && /image\//.test(entry.mime || '')) {
      const buf = decodeResourceBuffer(entry);
      let uri = null;
      try {
        const sharp = require('sharp');
        const jpeg = await sharp(buf).resize({ width: 1400, withoutEnlargement: true }).jpeg({ quality: 72, mozjpeg: true }).toBuffer();
        uri = 'data:image/jpeg;base64,' + jpeg.toString('base64');
        console.log('  hero ' + uuid.slice(0, 8) + ' -> ' + (jpeg.length / 1024).toFixed(0) + ' KB (from ' + (buf.length / 1024).toFixed(0) + ' KB)');
      } catch (e) {
        console.warn('  warn: sharp unavailable (' + e.message + ') — hero image dropped, keeps its background color.');
      }
      if (uri) replacement = 'url(' + uri + ')';
    }
    out = out.split('url("' + uuid + '")').join(replacement)
             .split("url('" + uuid + "')").join(replacement)
             .split('url(' + uuid + ')').join(replacement);
  }

  // Sanity check: never ship a tag MFL rejects.
  const banned = /<\/?(?:html|head|body|textarea)\b[^>]*>/i;
  if (banned.test(out)) {
    const b = out.match(banned)[0];
    const idx = out.search(banned);
    console.error('ERROR: output contains a banned MFL tag: ' + b);
    console.error('       …' + out.slice(Math.max(0, idx - 60), idx + 60).replace(/\n/g, ' ') + '…');
    process.exit(1);
  }

  fs.writeFileSync(OUT_PATH, out, 'utf-8');

  const bytes = Buffer.byteLength(out, 'utf-8');
  console.log('home-message-almanac.html generated.');
  console.log('  Path: ' + OUT_PATH);
  console.log('  Feed: ' + WEBAPP_URL + '?feed=almanac');
  console.log('  Runtime inlined: ' + (runtime.length / 1024).toFixed(0) + ' KB');
  console.log('  Size: ' + bytes + ' bytes (' + (bytes / 1024).toFixed(1) + ' KB) — MFL limit is 768 KB');
  if (bytes > 768 * 1024) console.warn('  ⚠ OVER the 768 KB MFL limit — lower the hero JPEG quality or resize smaller.');
}
