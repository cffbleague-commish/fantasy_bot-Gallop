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

// Logo box: 250x60 ripped-pill aspect -> ~4.17:1. 22px tall x 92px wide fits the dense
// table rows; background-size:contain letterboxes odd-aspect logos, left-aligned.
const ALM_LOGO_BOX = function (v) {
  return '<span style="display:inline-block;height:22px;width:92px;max-width:100%;vertical-align:middle;'
    + 'background-image:url({{ ' + v + '.logo }});background-size:contain;background-repeat:no-repeat;'
    + 'background-position:left center"></span>';
};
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
  'gap:4px;padding:12px 14px;border-bottom:1px solid var(--border);position:sticky;top:0;z-index:4;background:var(--bg-surface);">');
if (xdcNs === beforeSticky) console.warn('warn: H2H header not patched (sticky header not applied)');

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
