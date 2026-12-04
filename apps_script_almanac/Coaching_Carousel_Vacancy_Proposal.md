# Proposal: The Coaching Carousel & Vacancy Market

*A proposed replacement for the current "Vacancies" section of the CFFB Bylaws. Plain-language, with the exact scoring formulas inline. The existing coach-movement rules (what stays with a program vs. a coach) are preserved.*

---

## Why change it

Today a vacancy is awarded by the Commissioner on coach résumé alone (longest tenure → career wins → career PF/G → coin flip). That rewards good coaches but gives a weak, under-resourced program no way to compete for them, and it ignores how good the open *job* actually is.

This proposal turns vacancies into a transparent market: every open school is scored on how good a job it is, weak jobs automatically receive an enticement package to level the field, coaches rank the openings knowing those packages, and a published matching rule places them — with the Commissioner confirming every hire.

## Key terms

- **Program Strength** — a 0–100 score of how good an open job is (not brand/prestige).
- **Coach Rating** — a 0–100 score of a coach's résumé, used to settle who wins a contested school.
- **Vacancy Cycle** — the annual Feb 1–May 1 window when vacancies are filled.
- **Offer Package** — the enticements attached to a vacant school to attract coaches.

---

## 1. Program Strength — how good is the job?

Three equally-weighted factors, then converted to a league-wide percentile:

```
Program Strength = 0.34·RecentPerf + 0.33·RosterValue + 0.33·ProjBudget

  RecentPerf  = recency-weighted season score (the league Power-Ranking score),
                decayed so the last five seasons count ≈ 48 / 24 / 12 / 9 / 7 %
                (half-life ≈ 1 year)
  RosterValue = current roster's recruiting-class value, league-normalized 0–100
  ProjBudget  = next year's projected recruiting dollars (wins + awards +
                draft-prestige from graduating players + carryover), normalized 0–100

StrengthPercentile = rank of Program Strength among all ~100 programs, 0–100
```

*A program losing stars to graduation but holding a healthy budget is in good rebuilding shape, not bad shape — ProjBudget captures that.*

## 2. Offer Packages — leveling the field

A program's **deficit** is how far below the league median its Program Strength sits:

```
Deficit         = max(0, 50 − StrengthPercentile)     [50 = league median = target line]
DeficitFraction = Deficit / 50       0.00 (at/above median → no package) … 1.00 (last place)
```

The deeper the deficit, the richer the package the program automatically receives; programs **at or above the median get no package**. Packages are built **roster-first** and avoid "bailout" optics — direct cash is the last, smallest, hard-capped lever. As `DeficitFraction` climbs, levers unlock and upgrade in this order (cash only at the deepest deficit, capped at ≈ $25):

1. Early-declare retention discount (half → waived)
2. Redshirt grace
3. Transfer rebate boost (50% → 75% → 100%)
4. Extra / earlier devy pick
5. Buy-in reduction (→ waived)
6. A small **capped** recruiting-dollar head start — only for the most deficient programs, after all else is maxed

| Band | DeficitFraction | ≈ Strength percentile | Levers active (cumulative, roster-first) |
|---|---|---|---|
| **Strong** | 0 | ≥ 50th | none |
| **Small** | 0 – 0.25 | 37.5–50th | early-declare retention ½ · redshirt grace |
| **Moderate** | 0.25 – 0.50 | 25–37.5th | + transfer rebate 75% · devy pick +1 |
| **Large** | 0.50 – 0.75 | 12.5–25th | + early-declare waived · rebate 100% · earlier devy |
| **Bottomed-out** | 0.75 – 1.0 | < 12.5th | + buy-in waived · extra devy · capped cash |

Packages are auto-built from this ladder and published; the Commissioner may adjust within a program's allowance before they lock.

## 3. Coach Rating — who wins a contested school?

The winning-correlated stats are blended into one **Performance** figure (counted once, so a dynasty coach's edge doesn't compound), then four dimensions combine:

```
Performance  = 0.60·CareerWinPct + 0.25·PointsPerGame + 0.15·CoachOfYear   (one blend)

Coach Rating = 0.45·Performance + 0.20·Titles + 0.20·Tenure + 0.15·RecentForm

  CareerWinPct = career W / games, adjusted toward the league average for small
                 samples so a 1–2 game record can't spike it
  Titles       = national + conference championships (league-normalized)
  Tenure       = seasons in the league (experience that steadies a struggling program)
  RecentForm   = decaying average of inverted final national rank over the last
                 3 seasons (≈ 50 / 30 / 20 %)
```

New coaches **earn their rating from scratch** — with no Titles, Tenure, or Recent Form, a newcomer rates near the bottom until they produce. The *offer package*, not the rating, is what makes a weak job attractive to a newcomer.

## 4. The Carousel Process (annual, Feb 1 – May 1)

1. **Vacancies open** per existing rules (unpaid/non-voting by Jan 31, AFK, or a coach departing).
2. **Offer packages published & locked** — each vacant school's package is posted on the league site, then frozen.
3. **Coaches declare interest** — any coach (a current coach seeking to move, or a new applicant) ranks the vacancies they'd accept, seeing each school's full package, via the league home-page tool.
4. **Matching** — a published rule assigns coaches to schools.
5. **Commissioner confirms** — no hire is final until confirmed.

## 5. Matching Rule

A coach-proposing **deferred-acceptance** match (the stable-matching method used for medical-residency placement):

- Each coach's submitted ranking is used as-is (the published offer already shaped how they ranked).
- When multiple coaches want the same school, the school takes the higher **Coach Rating**.
- The outcome is *stable*: no coach–school pair would both rather have each other than their match.

Because packages are public and weak schools carry the biggest packages, a coach may rationally rank a weak-but-well-resourced school over a blueblood — which is how good coaches reach needy programs.

## 6. Commissioner Authority

The match produces **proposed** hires with the reasoning shown (each coach's rating, each school's package). The Commissioner confirms hires and may override any placement for the good of the league, with the reason logged.

## 7. What Transfers With a Coach (unchanged from current bylaws)

- Recruiting dollars earned stay with the **program**, not the departing coach.
- Devy draft rebate rights stay with the drafting **school**.
- Redshirts already granted are honored (no retro redshirts for prior starters).
- A coach taking a vacancy may persuade early declares at half rate that first season and may petition for retro medical redshirts under the existing criteria.

*Example:* A coach leaves 2–10 Western Michigan for an open Ohio State job. Western Michigan keeps the recruiting dollars and devy rebate rights it earned; the incoming Western Michigan coach inherits them — and, because WMU sits near the bottom of the league, inherits a **Bottomed-out** offer package (buy-in waived, 100% transfer rebate, an extra devy pick, a capped cash head start) that makes the rebuild a genuinely attractive job.

## 8. Transition (first cycle)

Career records (wins, tenure, titles) are compiled from past seasons into the league **Almanac** to seed Coach Ratings and Program Strength. Where early history is thin, the Commissioner may adjust seed values; all weights and thresholds (median target line, cash cap, lever tiers) are tunable and reviewed after the first cycle.
