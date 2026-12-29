# Code review: Bus Visitation Map

> **Historical snapshot, not current.** This review covers v26 as it stood on Dec 21, 2026 (commit `a3e7272`), and it has not been maintained since by design: it records what one review found that day. The blockers below were fixed in later versions (unmarked houses became tappable in every view, all 15 buses got traced outlines and house data, sync and the security floor were rebuilt, admin accounts with sign-in landed in v43-v45).
> For the current state of the app, read `AGENTS.md`: it is the living document and the source of truth for reviewers.

- **Version reviewed:** `a3e7272` (v26 plus `AGENTS.md`), 2026-12-21
- **Files:** `index.html`, `visits-api-azure-function.js`, `AGENTS.md`
- **No app code was changed.** This file is the only addition.

## Summary

The app is well thought out for the people using it, but it isn't ready for the captain and worker link rollout yet. Three things block it:

1. On a real worker or captain link, tapping an unmarked house does nothing.
2. Only Bus 8 has a full set of houses. Nine of the 15 buses have none.
3. Sync can lose visit history, and it brings back marks that people cleared.

**How this was tested:** the app ran on a local computer with real clicks, and the Azure function ran against a stand-in for Azure storage. The live site's data and the live Azure service were not touched. It was not tested on an iPhone. Items marked *(from reading)* come from the code and were not reproduced.

## Fix before sending out links

### 1. Workers and captains can't mark a new house

`index.html:626`, `index.html:1497`, `index.html:814`

The map's tap handler opens a house only in the demo (`?worker=1`). Dots are drawn only for houses that already have a mark, so an unmarked house has nothing to tap.

| View | Tap an unmarked house |
|---|---|
| Worker demo `?worker=1` | Opens |
| Worker link `?bus=8&w=...` | Nothing happens |
| Captain link `?bus=8` | Nothing happens |
| Key-in mode, after a reload | Nothing happens |
| Area circled a moment ago, same phone | Opens, until the page reloads or another area is circled |

The last row may be why this was missed: it works right after you draw an area.

**Fix:** use the demo's tap handling (`workerTapMark`) in every view when no drawing tool is active, including key-in mode. Then test with a real worker link, not the demo.

### 2. Most buses have no houses loaded

`index.html:181` (`GIS`), `index.html:142` (`CELLS`), `index.html:1272` (`BUS_GAUGE_STATIC`)

The file holds 8,722 buildings, all around Bus 8. Tappable buildings inside each bus outline:

| Bus | Tappable | Gauge total |
|---|---|---|
| 8 | 6,791 | 6,788 |
| 2 | 1,179 | 2,180 |
| 10 | 198 | 1,083 |
| 3 | 144 | 2,080 |
| 14 | 85 | 9,114 |
| 12 | 7 | 424 |
| 1, 5, 6, 11, 13, 15, 16, 19, 20 | 0 | 729 to 9,703 |

The 24 zones also cover only the Bus 8 area. A Bus 5 captain sees "0 of 24 zones, 0/7410 houses", which are Bus 8's numbers, and every gauge except Bus 8 stays at 0%.

**Fix:** roll out Bus 8 first, or load houses and zones for the other buses. Read item 3 before adding houses.

### 3. Adding or reordering houses would move everyone's marks

`index.html:338`, `index.html:1901`

A house's ID is its position in the building list. If the list is rebuilt in a different order, saved marks point at different houses, including "Do not visit" marks. A mark whose number isn't in the list stops the app partway through loading if the phone has any circled areas.

**Fix:** give each house a permanent ID, such as its OpenStreetMap building ID, before adding other buses. Until then, only add new houses to the end of the list. Skip marks whose house isn't found.

### 4. Sync can lose or undo work

| Problem | Where | What happens |
|---|---|---|
| Cleared marks return | `index.html:1588`, `1924` | "Clear mark" isn't recorded in the history, so the next sync restores the old mark. |
| "Clear all" doesn't clear everywhere | `index.html:1491-1496` | The message says Sync now clears all phones. It brings every mark back instead. |
| Edits don't sync | `index.html:1901`, function `:212-215` | The phone never sends `mts`, the edit time the server checks. The first note, signup and house number win, so a corrected phone number never reaches anyone else. |
| Failed reads look like success | function `:186` | If storage can't be read, a pull reports success with zero rows. A push at that moment overwrites the house's history, note and signup. |
| Only 1,000 houses load | function `:179-192` | The request for the second page is malformed. Later houses are missing from pulls, and pushing one overwrites its history. |
| Two phones at once | function `:78-90` | If two phones push the same house together, one visit is lost. The header comment says phones never overwrite each other, which is only true for different houses. |
| Saves aren't limited to 8 at a time | function `:90-93` | Every save starts immediately: 400 rows made 400 requests at once. |
| Last marks may not send | `index.html:1904` | Sync waits 8 seconds and doesn't retry. If the phone is locked first, marks wait for the next change on that phone. *(from reading)* |

**Fix:**

- Record a clear as its own dated history entry.
- Send an edit time with each note, signup and house number, and keep the newest.
- Return an error whenever a storage read fails, and never write after a failed read.
- Read with `visits()?$filter=PartitionKey eq 'all'` (URL-encoded), and pass `NextPartitionKey` and `NextRowKey` for later pages. This is the [documented form](https://learn.microsoft.com/rest/api/storageservices/query-timeout-and-pagination). The current `visits(PartitionKey='all')` form isn't in Microsoft's documentation, so check that pulls work against real Azure.
- Use the row's ETag with `If-Match`, and retry if another phone saved first.
- Keep an "unsent" flag, and send when the app opens or goes to the background.

### 5. "Start a fresh route week" erases the Do not visit list

`index.html:1479`, `index.html:1491`

"Clear all visit marks" is suggested for starting a new week. It also deletes Do not visit marks, notes, signups and visit history. A family that asked not to be visited could be visited again.

**Fix:** make the weekly reset keep Do not visit, Commercial, notes and signups. Put a full wipe behind a separate, clearly worded button.

## Fix soon

### 6. Worker links don't show the worker's area or name

`index.html:1868-1876`, `index.html:1909`, `index.html:1934`

- Areas and groups aren't synced, so a worker's phone has none. `AGENTS.md` says workers see only their group's area, but they see the whole map.
- The app never sends the roster to the server, so visits are tagged "Worker" instead of the person's name.
- Removing a worker doesn't turn off their link. *(from reading)*
- Links created from the super admin view say `bus=0`. *(from reading)*

### 7. Workers can mark a whole zone done

`index.html:1207`, `index.html:1771`

Admin mode is on by default, and workers have no tab to turn it off. A long press on the map turns a zone green. Default it to off, and don't allow it on worker links.

### 8. The signup form can erase itself

`index.html:1555-1564`

When the house-number lookup finishes, the popup is redrawn and anything typed in the signup form disappears. Update only the house-number field instead.

### 9. House-number lookup has two small bugs

`index.html:1562`, `index.html:1565`

- ZIP codes never fill in. The lookup service calls the field `postcode`, not `postal_code`.
- A found number isn't saved right away. The code stores it, then checks whether it's still missing, so the save never runs.

### 10. Adding a note removes a house from the total

`index.html:1235`, `index.html:1594`

A note on an unvisited house drops the total from 7,410 to 7,409, so a zone could turn green with that house never visited. Your rules say only Commercial is left out.

### 11. Phone storage isn't a safe only copy *(from reading)*

`index.html:1073-1087`

- Areas, groups and PINs exist only on one phone. Safari can clear a site's storage after about 7 days of browser use without a visit to that site, which is a real risk for a weekly program. Adding the app to the Home Screen helps.
- If a save fails, the error is hidden. Show a message instead.
- Two open tabs overwrite each other, and the "Open" button for captain links opens a second tab.
- "Reset everything" leaves the sync settings, so the old marks can sync back.

## Cleanup

- **Unused code:** prospects, prayer wall, sample pins, the old worker list and zone popups. `groupHouses` and `countsText` are each defined twice.
- **Wrong instructions:** the Workers tab says to tap a zone for street check-offs (`index.html:454`), but tapping a zone does nothing. The printed guide sends captains to an Admin tab they can't see.
- **Duplicate label:** worker links show "Bus 8 · Worker" twice.
- **`AGENTS.md`:** the saved-data key is `brm_state_v11`, not `brm_state`. `brm_pins` is read but never written.
- **Tests:** a few small tests for merging visits, clearing marks and reading more than 1,000 rows would catch most of item 4.

## What's working well

- Keeping a dated history for each house, rather than one status, is the right base for sync.
- The rules in `AGENTS.md` are clear, which made it easy to check the code against them.
- Printed worksheets and key-in serve members who don't use phones.
- One file with no build step keeps this free and easy to deploy.

## Suggested order

1. Make unmarked houses tappable in every view (item 1).
2. Protect the Do not visit list (item 5).
3. Fix sync, with tests (item 4).
4. Try it with Bus 8 only: one captain and two workers, on real iPhones.
5. Add permanent house IDs, then load the other buses (items 3 and 2).
