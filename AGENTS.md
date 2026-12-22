# AGENTS.md — Bus Visitation Map

A guide for any AI agent (or human) working in this repository.

## What this project is

A single-file web app (`index.html`) that helps a church run its weekly bus-visitation program in the Oklahoma City area. Bus captains and volunteer workers walk assigned neighborhoods, mark each house's outcome, and the app tracks progress per route, per area, and per quadrant zone.

- Live site: https://yernarcreekmore.github.io/bus-visitation-map/
- Owner / super admin: **@YernarCreekmore**. He is the sole approver for design, scope, and deployment decisions.

## Solution architecture

- **One file, no build.** All HTML, CSS, and JS live in `index.html` (vanilla JS, Leaflet + OpenStreetMap tiles via CDN). GitHub Pages serves `main` directly. There is no bundler, package manager, or CI.
- **Client state.** Everything (house marks, groups, rosters, captain sign-ins, sync config) is stored per phone in `localStorage` under `brm_*` keys (`brm_state`, `brm_pins`, `brm_roster`, `brm_auth`, `brm_azure`, `brm_sync`).
- **Shared sync (optional).** A small Azure Functions HTTP API (`/api/visits`) accepts JSON actions `ping` / `push` / `pull` to move house marks between phones (a captain pushes and pulls their own bus; the super admin uses bus 0 for all). Config arrives as a `?az=` base64 URL parameter and is cached in localStorage.
- **Map data baked into the file.** `BUS_TERR` holds traced territory polygons for all 15 routes (buses 1, 2, 3, 5, 6, 8, 10, 11, 12, 13, 14, 15, 16, 19, 20). `BUS_GAUGE_STATIC` holds per-bus house totals for the fuel-gauge widgets. House dots come from OSM building footprints; 24 quadrant `CELLS` power the zone tracker.

## Roles and link shapes

| URL | Who | What they see |
|---|---|---|
| plain link | Super admin | Everything: Map, Workers, Captains, Admin |
| `?bus=N&p=<pin-hash>` | Bus captain (6-digit PIN, signed in once per phone) | Their bus's area and captain tools |
| `?w=<worker-id>` | Worker | Their assigned group's area only, no login |
| `?worker=1` | Worker demo | Sandboxed demo mode |

- The **Captains** tab holds visits, groups, zones, and key-in. The **Admin** tab (super admin only) holds: Buses (all 15 outlines + gauges), Captain links (per-bus PIN generator), Backup & reset, Azure sync.
- Captain links are generated in Admin > Captain links; the PIN is texted separately from the link and stored as a hash.

## Domain rules (do not break these)

- House outcomes: **Wants to come** (or wants more info), **Thinking** (visited, wants to wait), **Not home**, **Do not visit** (no-soliciting or asked us not to return), **Commercial**.
- Every outcome counts in the house total with a breakdown. Commercial buildings are excluded from counts entirely. Do-not-visit houses count as handled but never as visited, and stay distinct from commercial.
- There is no separate "mark a house" button: tapping a house dot opens its popup directly.
- Quadrant zones turn green automatically once every workable house inside is marked (amber = some left, white = none marked). An admin long-press can force-mark or unmark a zone.
- Every mark keeps its date; each house keeps a per-visit history.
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

## Current status (as of 2026-12-21)

- v26 is live on `main`: real traced outlines for all 15 buses plus recounted gauge totals.
- Sitting in the local working copy, not yet pushed: removal of the legacy black boundary line on the Map tab (a leftover coverage outline from the bus-8-only era, superseded by the real outlines).
- Next up per the owner: a button placement / ease-of-access pass, then captain and worker link rollout. A later possibility: handing "wants to come" signups to the church's separate bus app.
