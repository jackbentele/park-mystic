# Park Mystic

A phone-first map that answers one question for Los Angeles and West Hollywood:
**"I'm parking here until ___. Which curbs won't get swept, and where does my permit work?"**

Open it, pick when you'll be back, and every nearby curb is colored for your whole stay:

| Color | Meaning |
|---|---|
| Green | No sweep during the stay, and no permit rule against you. Certain. |
| Red, dashed | Swept while you're parked; labeled with the day. |
| Amber | Probably fine, but something is uncertain. Tap for the reason. |
| Dark | Another district's permit hours overlap your stay. |
| Gray | The city has no schedule for that block. |

**Green only means certain.** A holiday the city hasn't confirmed yet, two city maps
that disagree, a schedule that can't be read, or an LA permit district with
unpublished hours all show amber. Posted signs are the final word.

## Data

| Source | What it gives | Currency |
|---|---|---|
| StreetsLA posted routes (ArcGIS) | LA sweep areas, one record per side of the street | edit date shown in the app |
| LADOT Preferential Parking Districts (data.lacity.org `s3st-6nwi`) | LA permit district outlines, no hours | 2015, still LADOT's linked map |
| West Hollywood `DPW/Street_Sweeping` (gis.weho.org) | one line per curb, by day and time | traced from the city's Jan 2008 maps |
| West Hollywood permit hours (`Parking/ParkingPermit_EnforcementHrs`) | district and hours per block side | current city layer |
| West Hollywood address lookup (`OnlineLookups/3`) | independent day per block, used as a cross-check | current city layer |
| `config/holidays.*.json` | holidays with no sweeping, per city | LA: StreetsLA calendar; WeHo: city holiday table |

## How it stays accurate

- `tests/la-2026-calendar.test.ts` checks every day of 2026 against the official
  StreetsLA calendar, read straight from the PDF's cell colors
  (`scripts/extract-la-calendar.py`), not from our own rules.
- `tests/acceptance.test.ts` runs known answers against the data the app ships,
  so a city change that breaks them fails the weekly refresh instead of reaching the phone.
- `npm run refresh` stops without writing anything on a missing field, an unknown
  day or week value, a truncated download, or a record count that jumps more than 25%.

## Every year

The weekly GitHub job (`.github/workflows/refresh.yml`) re-copies both cities'
data, re-runs the tests, publishes if anything changed, and opens an issue when:

- StreetsLA posts a new yearly calendar (usually in December). The issue lists
  the steps: extract the calendar, confirm its "City Holiday" dates, add them under
  `verified` in `config/holidays.la.json`.
- It's December and next year's West Hollywood holidays aren't confirmed.
- A refresh fails. The live app keeps the last good copy.

Until a year is confirmed, its holidays are projected from the rules and the app
never calls a block clear because of one.

## Develop

```bash
npm ci
npm run dev        # http://localhost:5173/park-mystic/
npm test
npm run refresh    # re-copy city data into public/data/
npm run build
```

Map tiles: [OpenFreeMap](https://openfreemap.org) (© OpenMapTiles, © OpenStreetMap contributors).
Address search: [Photon](https://photon.komoot.io). No accounts or API keys.
