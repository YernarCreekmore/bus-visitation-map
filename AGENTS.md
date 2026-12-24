# AGENTS.md — Bus Visitation Map

A guide for any AI agent (or human) working in this repository.

## What this project is

A single-file web app (`index.html`) that helps a church run its weekly bus-visitation program in the Oklahoma City area. Bus captains and volunteer workers walk assigned neighborhoods, mark each house's outcome, and the app tracks progress per route, per area, and per quadrant zone.

- Live site: https://yernarcreekmore.github.io/bus-visitation-map/
- Owner / super admin: **@YernarCreekmore**. He is the sole approver for design, scope, and deployment decisions.

## Solution architecture

- **One file, no build.** All HTML, CSS, and JS live in `index.html` (vanilla JS, Leaflet + OpenStreetMap tiles via CDN). GitHub Pages serves `main` directly. There is no bundler, package manager, or CI.
- **Client state.** Everything (house marks, groups, rosters, captain sign-ins, sync config) is stored per phone in `localStorage` under `brm_*` keys (`brm_state_v11`, `brm_pins`, `brm_roster`, `brm_auth`, `brm_azure`, `brm_sync`).
- **Shared sync (optional).** A small Azure Functions HTTP API (`/api/visits`) accepts JSON actions (`ping`, `login`, `push`, `pull`, `setpin`, `roster`, `addtoken`, `listtokens`, `deltoken`) to move house marks between phones. Every data action is authenticated: the super admin sends their admin key; a captain or worker sends a personal revocable token (captains get one on PIN sign-in, workers get one baked into their link). Captain PINs are checked on the server (salted hash, 5 wrong tries locks the bus for 15 minutes). The sync address is baked into the app or set in the admin panel; links never carry it, the function key, or a PIN hash. CORS allows only the Pages origin.
- **Map data baked into the file.** `BUS_TERR` holds traced territory polygons for all 15 routes (buses 1, 2, 3, 5, 6, 8, 10, 11, 12, 13, 14, 15, 16, 19, 20). `BUS_GAUGE_STATIC` holds per-bus house totals for the fuel-gauge widgets. House dots come from OSM building footprints; 24 quadrant `CELLS` power the zone tracker.

## Roles and link shapes

| URL | Who | What they see |
|---|---|---|
| plain link | Super admin | Everything: Map, Workers, Captains, Admin |
| `?bus=N` | Bus captain (6-digit PIN, checked on the server, signed in once per phone) | Their bus's area and captain tools |
| `?w=<worker-id>&k=<token>` | Worker | Their assigned group's area only; personal token, no login |
| `?worker=1` | Worker demo | Sandboxed demo mode |

- The **Captains** tab holds visits, workers, zones, and the bus lineup. The **Workers** page (v32) is roster-first: one add-worker button, a row per worker with their permanent private link and a one-tap weekly group picker, and a guarded remove ("their link will stop working for good"). The circled-areas list moved onto the same page below the roster. The **Admin** tab (super admin only) holds: Buses (all 15 outlines + gauges), Captain links (per-bus PIN generator), Backup & reset, Azure sync. The Admin tab has no pill row: the top-bar dropdown is the only way to switch sub-pages.
- Map outlines: the super admin's Map tab has a bus-outline chip bar (Show all / Hide all + one colored chip per bus). Chips are independent toggles (multi-select is the point), persist in `brm_busshow`, default bus 8, and never auto-zoom.
- Captain links are generated in Admin > Captain links; the PIN is texted separately from the link and stored as a hash.

## Domain rules (do not break these)

- House outcomes: **Wants to come** (or wants more info), **Thinking** (visited, wants to wait), **Not home**, **Do not visit** (no-soliciting or asked us not to return), **Commercial**.
- Every outcome counts in the house total with a breakdown. Commercial buildings are excluded from counts entirely. Do-not-visit houses count as handled but never as visited, and stay distinct from commercial.
- There is no separate "mark a house" button: tapping a house dot opens its popup directly.
- Quadrant zones turn green automatically once every workable house inside is marked (amber = some left, white = none marked). An admin long-press can force-mark or unmark a zone.
- Every mark keeps its date; each house keeps a per-visit history.
- Monday rollover: the first time a device opens after the week flips to Monday, group assignments on areas AND worker group tags clear automatically. House marks, visit history, signups, and gauges stay. Nothing is manual for the owner or captains.
- Older members are supported through printed paper versions (house counts, worksheets with outcome boxes), not by simplifying the app for in-app use.
- Visual identity follows the church site's steel-blue palette (the `#47779f` family).
- This app is bus visitation only. A church-wide visitation tool is a separate future app, not new tabs here.
- No area numbering ("Area N of M" or type-a-number navigation): deliberately removed. Areas are picked by tapping.

## Data provenance

- The 15 territory outlines were georeferenced and traced from a 16-page print map (an MS Streets & Trips 2012 export). Each page's placement was locked against a road raster; do not redraw them by eye.
- Gauge totals are recomputed from real building footprints against the traced outlines; edge counts are approximate (±2 houses is acceptable to the owner).

## Working with the owner

- **Batch deploys.** Build changes locally; push to GitHub only when the owner asks for a deploy. Never push unasked.
- Present a plan and get an explicit go-ahead before building anything new.
- Keep the stack free (no paid services) and single-file; do not split files or add a bundler without approval.
- Primary device is iPhone Safari; validate JS parses cleanly before every push and verify the live site after deploying.

## Plan sync (v32, built 2026-12-23)

The Azure sync now carries the full picture: the super admin's push includes a `plan` object (areas, groups, worker roster, plus a millisecond revision stamp `rev`). The server stores it in a `plan` table (admin key required to write) and every pull returns it. Merge rules, chosen after the owner's Dec 23 direction:

- **Super admin is authoritative.** Any plan mutation (add/remove worker, weekly group tag, area assign/remove, group create/rename/remove, rollover clear) bumps `rev` (`brm_plan_rev`). On pull, a device adopts a remote plan only when `remote.rev` is strictly newer than its own.
- **Adopt = union, never delete.** Shared ids/names take the remote copy; local-only areas, groups, and roster entries survive so a device that was offline keeps its work. Worker tokens are never synced in the plan; tokens live in the server's `tokens` table and Copy link recovers a worker's token via `listtokens` (matching bus + role + name) instead of minting a second one.
- **Rollover interplay.** Any device opening after Monday 00:00 has already cleared its tags before it can produce a newer rev, so a newer remote plan can never resurrect last week's assignments.

The manual "Download backup" still works as a belt-and-suspenders copy; with plan sync it no longer has to run monthly.

## Current status (as of 2026-12-23, v32)

- The security floor is built in the local working copy (this push): per-person tokens checked on the server, server-side PIN with lockout, admin sign-in gate, full text escaping, no sync config or function key in links, CORS pinned, PIN-free backups. Deploy checklist on the Azure side was done with the owner: function code pasted, auth level anonymous, CORS set to the Pages origin, and the app's baked-in default sync URL filled in.
- v32 (this push): roster-first Workers page, Monday rollover, resets super-admin-only (typed RESET confirm), key-in removed (print layouts stay), two-tone gauge bands with a solid black outline (official bus colors, white tones on white bodies), super-admin bus-outline chips on the Map, and plan sync as described above.
- Next up per the owner: captain and worker link rollout waits on the remaining security-floor review. The printed guides in `guides/` still describe the old key-in flow and need a refresh. A later possibility: handing "wants to come" signups to the church's separate bus app.
