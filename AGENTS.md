# AGENTS.md — Bus Visitation Map

A guide for any AI agent (or human) working in this repository. Written for a reviewer bot as much as for a builder.

## What this project is

A single-file web app (`index.html`) that helps a church run its weekly bus-visitation program in the Oklahoma City area. Bus captains and volunteer workers walk assigned neighborhoods, mark each house's outcome, and the app tracks progress per route, per area, and per quadrant zone.

- Live site: https://yernarcreekmore.github.io/bus-visitation-map/
- Owner / super admin: **@YernarCreekmore**. He is the sole approver for design, scope, and deployment decisions.
- **Repository visibility:** the repo is PUBLIC for the time being so GitHub Pages can serve the site while active changes land. The plan is to move the site to a custom domain, then make the repo private again. Until then, treat everything in the repo as public: no secrets, keys, PINs, or private review notes ever go in a committed file.

## Solution architecture

- **One file, no build.** All HTML, CSS, and JS live in `index.html` (vanilla JS, Leaflet + OpenStreetMap tiles via CDN). GitHub Pages serves `main` directly. There is no bundler, package manager, or CI.
- **Server.** `visits-api-azure-function.js` is the source of truth for the Azure Function (`/api/visits` on Function App SWBC-Bus-Visit, West US 3). Deploy recipe that works (proven Dec 27-28): in the Kudu DebugConsole at C:\home, run `curl -Lo vNN.js -H "Accept: application/vnd.github.raw" "https://api.github.com/repos/YernarCreekmore/bus-visitation-map/contents/visits-api-azure-function.js?ref=main"`, check the size (a ~470-byte Fastly 503 HTML page can silently save over the target), `certutil -hashfile vNN.js MD5` against the local/GitHub md5, then `move /y vNN.js site\wwwroot\Visits\index.js`. The console needs REAL keystrokes: browser type with the keys input method; pasted text does not stick. After any server deploy, verify with health requests (ping, a bus-0 pull, and an admin-keyed push) before trusting sync; since v42 the ping response carries the server version ("ver":"v42").
- **Client state.** Everything (house marks, groups, rosters, captain sign-ins, sync config) is stored per phone in `localStorage` under `brm_*` keys (`brm_state_v11`, `brm_pins`, `brm_roster`, `brm_auth`, `brm_azure`, `brm_sync`, `brm_busshow_v2`, `brm_plan_rev`).
- **Shared sync (optional).** The Azure Function accepts JSON actions (`ping`, `login`, `push`, `pull`, `setpin`, `roster`, `addtoken`, `listtokens`, `deltoken`, `adminping`) to move house marks and the full plan between phones. Every data action is authenticated: the super admin sends their admin key; a captain or worker sends a personal revocable token (captains get one on PIN sign-in, workers get one baked into their link). Captain PINs are checked on the server (salted hash, 5 wrong tries locks the bus for 15 minutes). The sync address is baked into the app or set in the admin panel; links never carry the function key, a PIN, or a PIN hash. CORS allows only the Pages origin.
- **Map data baked into the file.** `BUS_TERR` holds traced territory polygons for all 15 routes (buses 1, 2, 3, 5, 6, 8, 10, 11, 12, 13, 14, 15, 16, 19, 20). `BUS_GAUGE_STATIC` holds per-bus house totals for the fuel-gauge widgets. House dots come from OSM building footprints; 24 quadrant `CELLS` power the zone tracker.

## Roles and link shapes

| URL | Who | What they see |
|---|---|---|
| plain link | Super admin | Everything: Map, Workers, Captains, Admin |
| `?bus=N` | Bus captain (6-digit PIN, checked on the server, signed in once per phone) | Their bus's area and captain tools |
| `?w=<worker-id>&k=<token>` | Worker | Their assigned group's area only; personal token, no login |
| `?worker=1` | Worker demo | Sandboxed demo mode |

- The **Captains** tab holds visits, workers, zones, and the bus lineup. The **Workers** page (v32) is roster-first: one add-worker button, a row per worker with their permanent private link and a one-tap weekly group picker, and a guarded remove ("their link will stop working for good"). The circled-areas list moved onto the same page below the roster. The **Admin** tab (super admin only) holds: Buses (all 15 outlines + gauges), Captain links (per-bus PIN generator), Backup & reset, Azure sync. The Admin tab has no pill row: the top-bar dropdown is the only way to switch sub-pages.
- Map outlines: the super admin's Map tab has a bus-outline chip bar (Show all / Hide all + one colored chip per bus). Chips are independent toggles (multi-select is the point), persist in `brm_busshow_v2`, and **default to none shown** (an absent state means off; tap a chip to show that bus's outline, Show all to see everything at once). Chips never auto-zoom, and the chip bar is the only thing that draws bus outlines on the Map tab: the old jump-to-bus dashed outline is gone (v38), so unselecting a chip always fully removes that bus's outline. Each outline carries a big label pill ("Bus 8") in the bus's own color; from v36 the label is larger and bolder with contrast-aware ink (dark text on light fills such as bus 13 yellow and bus 20 grey) so it reads on any map background.
- Captain links are generated in Admin > Captain links; the PIN is texted separately from the link and stored as a hash.
- Worker private URLs are permanent: workers move between weekly groups by assignment, never by re-issuing a link.

## Domain rules (do not break these)

- House outcomes: **Wants to come** (or wants more info), **Thinking** (visited, wants to wait), **Not home**, **Do not visit** (no-soliciting or asked us not to return), **Commercial**.
- Every outcome counts in the house total with a breakdown. Commercial buildings are excluded from counts entirely. Do-not-visit houses count as handled but never as visited, and stay distinct from commercial.
- There is no separate "mark a house" button: tapping a house dot opens its popup directly.
- Quadrant zones turn green automatically once every workable house inside is marked (amber = some left, white = none marked). An admin long-press can force-mark or unmark a zone.
- Every mark keeps its date; each house keeps a per-visit history.
- Monday rollover: the first time a device opens after the week flips to Monday, group assignments on areas AND worker group tags clear automatically. House marks, visit history, signups, and gauges stay. Nothing is manual for the owner or captains.
- Resets and clears are super-admin-only (v32): captains get no reset ability at all; the typed-RESET confirm guards the dangerous ones.
- Older members are supported through printed paper versions (house counts, worksheets with outcome boxes), not by simplifying the app for in-app use.
- Visual identity follows the church site's steel-blue palette (the `#47779f` family); bus identity uses the official per-bus colors with two-tone gauge bands and a solid black outline.
- This app is bus visitation only. A church-wide visitation tool is a separate future app, not new tabs here.
- No area numbering ("Area N of M" or type-a-number navigation): deliberately removed. Areas are picked by tapping. Key-in (map-based keying) was removed in v32 and stays out; the future church-wide app is where it may return.

## Data provenance

- The 15 territory outlines were georeferenced and traced from a 16-page print map (an MS Streets & Trips 2012 export). Each page's placement was locked against a road raster; do not redraw them by eye.
- Gauge totals are recomputed from real building footprints against the traced outlines; edge counts are approximate (±2 houses is acceptable to the owner).

## Plan sync (v32, built 2026-12-23)

The Azure sync carries the full picture: the super admin's push includes a `plan` object (areas, groups, worker roster, plus a millisecond revision stamp `rev`). The server stores it in a `plan` table (admin key required to write) and every pull returns it. Merge rules, chosen after the owner's Dec 23 direction:

- **Super admin is authoritative.** Any plan mutation (add/remove worker, weekly group tag, area assign/remove, group create/rename/remove, rollover clear) bumps `rev` (`brm_plan_rev`). On pull, a device adopts a remote plan only when `remote.rev` is strictly newer than its own.
- **Adopt = union, never delete.** Shared ids/names take the remote copy; local-only areas, groups, and roster entries survive so a device that was offline keeps its work. Worker tokens are never synced in the plan; tokens live in the server's `tokens` table and Copy link recovers a worker's token via `listtokens` (matching bus + role + name) instead of minting a second one.
- **Rollover interplay.** Any device opening after Monday 00:00 has already cleared its tags before it can produce a newer rev, so a newer remote plan can never resurrect last week's assignments.

The manual "Download backup" still works as a belt-and-suspenders copy; with plan sync it no longer has to run monthly.

## Change history (December 2026)

- **v20–v23 (early Dec):** clean-slate rebuild from the old demo file; four-tab layout; captain PIN sign-in; private worker links with name tags; backup locked to super admin; Azure sync wired up.
- **v24–v26:** fuel gauges, all-bus lineup, printable captains guide and worksheets, per-bus house totals; all 15 territory outlines traced from the print map and gauge totals recounted.
- **v27–v28:** security floor landed with the Azure deploy (tokens, server-side PIN, admin gate, escaping, CORS pinning); sync errors show the real reason; Test connection verifies the admin key.
- **v29–v31:** Table storage auth corrected on both sides; sync-now false failure fixed (a successful pull was misread as a failure, so nothing ever sent); tap-to-mark in every view; do-not-visit territory guard; clear-sync tombstones; newest-edit-wins merge; official bus colors; dropdown z-index fix; captain and worker PDF guides.
- **v32 (Dec 23):** roster-first Workers page, automatic Monday rollover, super-admin-only resets, super-admin bus-outline chips on the Map, two-tone gauges with black outlines, full-picture plan sync, key-in removed.
- **v33 (Dec 23, server):** Table storage auth scheme corrected after a deploy regression; raw storage error text surfaced in messages.
- **v34–v35 (Dec 23, client):** outlines default to all buses shown and the chip bar shows on first load; removed leftover key-in references that crashed page startup (the crash had silently killed the outlines, the chip bar, the admin gate, and the on-open sync pull — everything after map init).
- **v36 (Dec 24, this push):** bus outline labels made larger and bolder (13px, weight 900, bigger pill, white border and shadow), with contrast-aware ink so light fills (bus 13, bus 20) use dark text; sync panel version bump.
- **v37 (Dec 24):** the outline chip bar was rendering inside the header panel and was unclickable; it now docks just below the header like the other bars.
- **v38 (Dec 24, this push):** fixed the phantom outline: the jump-to-bus action (Open area) drew its own dashed outline on a layer the chips never controlled, so an unselected bus kept showing one; it now selects that bus's chip instead, and bus outlines start hidden until a chip is tapped (owner's click-to-see rule). Also repaired the v36 label pill, which a quoting slip had rendered as unstyled black text; labels are the colored pill again with contrast-aware ink, and active chips use it too.
- **v42 (Dec 28, ~12:15 PM CST, deployed and verified):** three server fixes from the code re-review: (1) PIN-lockout burst hole closed: `bumpAttempts` no longer relies on `If-None-Match` on the first write (Azure Table replace ignores it), the no-row path now uses Insert Entity (POST, 201 = written, 409 = another request won and the caller retries through the If-Match path); (2) plan push writes the workers row for all 15 buses including empty lists (`ROSTER_BUSES` const), and the admin pull groups rosters by `RowKey`, so moving a bus's last worker away no longer leaves a stale list; (3) `ship/visits-api-azure-function.js` synced with the main file (24,269 B, md5 c7f44110b497fdb620b03eb47a2f422b); `ping` now returns `ver: "v42"`. Verified: health check (ping/adminping/pull bus 0/push bus 0), and the burst test the re-review asked for: 20 simultaneous wrong PINs on bus 16 with no prior attempts row -> 1 got "That PIN does not match.", 19 got 429 locked; only 1 guess checked (cap 5). Bus 16's PIN locked ~15 min as a side effect and self-clears.

- **v41 (Dec 27, deployed ~12:00 PM CST):** (1) `AZ_DEFAULT_URL` now holds the function URL (no key), so a fresh captain or worker phone syncs without typing anything and captains get the PIN screen; the admin gate verifies the key against the resolved URL. (2) Workers carry their own bus: new worker records save `bus` (captain's bus on a captain view, pilot 8 for the admin), the admin Workers page has a per-row bus picker (`workerSetBus`) that re-mints the token when the bus changes and deletes the stale token via `deltoken`; `workerMint`, `workerTokenMatch` and `workerCopyLink` all use `wBus(w)` instead of `BUS_NUM`. (3) Super admin sync: `houseBusOf` builds a cached house-to-bus map (point-in-polygon over the traced outlines first, construction-order fallback so every house gets a bus), `azPush` stamps each admin row with its house's bus, and the server files rows per bus (deleting the old bus-0 copy when a row moves); the admin pull scans the whole visits table (all buses merged) and returns the workers table grouped by bus; the client ignores the roster object (roster flows through the plan). (4) Roster per bus: `planObj` includes each worker's bus, `mergePlan` copies it, and the server splits the plan's roster into the workers table per bus so captain pulls return their own workers. (5) PIN gate: the server counts the attempt before checking the PIN (`bumpAttempts` with `putEntityIf` etag CAS, 6 retries, fail closed), tries 1-5 are checked, the 6th is refused, a correct PIN clears the counter; the client's Sign in button cannot double-fire. (6) Sync panel heading v41. Verified: `node --check` clean on both files; runtime smoke (stubbed DOM/Leaflet) ran clean in bare, bus 1, bus 8 and worker modes; `houseBusOf` tally: all 52,730 houses assigned, 0 unassigned (pip-first counts differ from construction counts where outlines overlap, e.g. bus 2 pip-counts 2,655 vs 1,310 construction, because overlapping traced outlines give the house to the first bus in key order). Deploy order on the owner's go: server first via Kudu, health check, then the client push.
- **v40 (Dec 24, ~4:05 PM CST, deployed ~4:20 PM CST, live md5 13316263883c3c5fbb035614342e374a):** (1) circles work on every bus: area house counts come from the full house set (all 15 territories) instead of the pilot-only building data, and saving a circle now draws a small tappable dot on every unmarked house inside it (captain views only dot houses inside their own territory). Parking + side streets stay pilot-map features; circles outside the pilot say "house count only". House number tags are not in the extra territories' data, so popups out there show just "House". (2) super admin: the bus 8 pilot grid + its 4 edge labels no longer draw by default; both follow the bus 8 chip (tap 8 to show, tap again to hide). Bus 8 captain view unchanged. Verified in the node harness: 4 modes clean, super admin pilot default-off + chip toggle, bus 1 circle counts and dots a house, pilot circle still counts via building polygons (17/17).
- **v39 (Dec 24, deployed Dec 24, live md5 f720b68983d6af695d5f67d493d061dd):** per-bus quadrant tracking. Every bus now has its own 4x6 quadrant grid auto-fit inside its traced outline, numbered per bus, same automatic green/amber/white tracking; bus 8 keeps its hand-traced 24-zone pilot grid unchanged. House data pulled fresh from OpenStreetMap for all 15 territories (about 35,000 extra house pins, deduped against the pilot data). Captains and workers see only their own bus's grid on the map; the super admin still sees bus 8's grid at all times, and a bus's outline chip now also shows that bus's quadrant grid. Gauges went live per bus (real house counts and quadrant chunks instead of static estimates). Admin long-press force-done works on any bus's quadrants. State gains a per-bus force-done store (zb) that old backups load fine without. Verified by running the whole script in three simulated sessions (bare link, bus 1 captain, bus 8 captain/worker): clean startup, bus 1 shows 18 quadrants / 5,727 houses, bus 8 totals tick 7,410 to 7,564 from the fresh edge pull.

## Working with the owner

- **Batch deploys.** Build changes locally; push to GitHub only when the owner asks for a deploy. Never push unasked.
- Present a plan and get an explicit go-ahead before building anything new.
- Keep the stack free (no paid services) and single-file; do not split files or add a bundler without approval.
- Primary device is iPhone Safari (MacBook is the working device). Before every push, verify the JS parses cleanly AND, after deploying, load the live page and read the browser console: a removed feature can leave an undeclared global that crashes startup and silently kills everything after map init (that is exactly what v35 fixed), and a parse-only check will not catch it.

## Notes for reviewing agents

Good starting points, in order:
1. `visits-api-azure-function.js` — the server's auth surface: admin key vs personal tokens, server-side PIN check and lockout, which actions require which credential, and what errors are returned.
2. The client's persistence and sync paths in `index.html` — what is stored in `localStorage`, how marks and plans merge on pull, and how all text is escaped before rendering (`escA`).
3. The plan-sync merge rules above (super admin authoritative, union adopt, rollover interplay).
4. The domain rules section — it is the spec the UI must not drift from.

The security floor requirements and the review that shaped them are held privately by the owner; this file documents the built behavior, not the review's contents.

## Current status (as of 2026-12-28, v41 client live / v42 server live)

- Security floor is live end-to-end: server v33 and client v32+ are deployed and verified (health checks pass; plan push/pull round-trips with the admin key).
- Sync is verified working from phone and MacBook; the on-open auto-pull runs again after the v35 fix.
- v40 live (deployed Dec 24, live md5 13316263883c3c5fbb035614342e374a): circles count and dot houses on every bus, and the super admin bus 8 pilot grid + edge labels follow the bus 8 chip.
- v41 client live (deployed Dec 27, live md5 645227508549e78afe58c011bb85c3af); v42 server live (deployed Dec 28, md5 c7f44110b497fdb620b03eb47a2f422b). v41 notes: the sync URL is baked into the client so fresh captain/worker phones sync and captains get the PIN screen; each worker record carries its own bus number (per-row picker on the admin Workers page) and minting, token lookup and Copy link use it, replacing the old bus-0 tokens; the admin's marks are filed under the house's own bus and the admin pull returns every bus's marks merged (legacy bus 0 rows kept and visible to the admin); the plan push files the worker roster per bus so each captain pulls their own workers; the PIN lockout now counts every attempt before checking the PIN with optimistic concurrency (etag If-Match), so simultaneous guesses cannot slip past the 5-try limit. Server changes beyond the PIN fix: per-bus filing on admin push with legacy bus-0 cleanup, admin pull = full-table scan, plan push writes the workers table per bus. Verified: node --check on both files, runtime smoke clean in all 4 session modes, house-to-bus mapping covers all 52,730 houses with zero unassigned.
- Next up per the owner: captain and worker link rollout (bus 8 pilot first) awaits the owner's go; the printed guides in `guides/` predate the v32 key-in removal and need a refresh; the site moves to a custom domain, then the repo goes private; a later possibility is handing "wants to come" signups to the church's separate bus app.
