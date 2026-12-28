// Azure Function "visits" - zero-dependency Node HTTP trigger for the bus visitation map.
// Paste this whole file into the function's Code + Test editor (replaces the starter code).
//
// App settings required (Function App > Environment variables):
//   STORAGE_CONNECTION_STRING - your storage account's connection string (Access keys blade)
//   ADMIN_KEY                 - any long random text only the super admin knows
//
// Function app settings to set once in the portal:
//   Function auth level: anonymous. Callers are checked HERE instead:
//     - the super admin sends their ADMIN_KEY with every request, or
//     - a captain or worker sends their own personal token (one per person,
//       revocable at any time). The old function key is no longer used by the app.
//   CORS: allow only https://yernarcreekmore.github.io
//
// POST JSON body decides the action:
//   {"action":"ping"}                                            -> {"ok":true}   (no auth)
//   {"action":"adminping","adminKey":"..."}                      -> {"ok":true}   (checks the admin key)
//   {"action":"login","bus":8,"pin":"123456"}                    -> {"ok":true,"token":"..."}  (rate-limited)
//   {"action":"push","rows":[{i,st,log,note,hn,hz,sg,mts}],"plan":{...}} -> {"ok":true,"saved":N}  (token or admin; plan stored only from admin)
//   {"action":"pull","bus":8}                                    -> {"ok":true,"rows":[...],"roster":[...],"plan":{...}}  (token or admin)
//   {"action":"setpin","bus":8,"pin":"123456","adminKey":"..."}  -> {"ok":true}   (admin; stores salted hash)
//   {"action":"roster","bus":8,"roster":[...],"adminKey":"..."}  -> {"ok":true}   (admin)
//   {"action":"addtoken","bus":8,"role":"worker","who":"Dana","adminKey":"..."} -> {"ok":true,"token":"..."}  (admin)
//   {"action":"listtokens","adminKey":"..."}                     -> {"ok":true,"tokens":[...]}  (admin)
//   {"action":"deltoken","token":"...","adminKey":"..."}         -> {"ok":true}   (admin)
//
// Tables used: visits, pins, attempts, tokens, workers, plan - created automatically on first use.
// The church's 15 bus routes; every bus gets a workers row on plan push, empty or not.
const ROSTER_BUSES = ["1", "2", "3", "5", "6", "8", "10", "11", "12", "13", "14", "15", "16", "19", "20"];
// The "plan" table holds one row: the full picture (areas, groups, worker roster) the super admin
// pushes; every device adopts a newer plan on pull, so areas and groups live on the server too.
// Rows merge by timestamp on the server: a phone can only overwrite a house it
// actually changed, so two phones editing different houses never clobber each other.
// Pins are stored salted+hashed. A bus locks for 15 minutes after 5 wrong PIN tries.
// A failed storage read returns an error; callers must never write after a failed read.

module.exports = async function (context, req) {
  const ORIGIN = "https://yernarcreekmore.github.io";
  const H = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": ORIGIN,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin"
  };
  const out = (code, obj) => { context.res = { status: code, headers: H, body: JSON.stringify(obj) }; };
  let body = {};
  try { body = (typeof req.body === "string") ? JSON.parse(req.body) : (req.body || {}); } catch (e) { body = {}; }
  const action = body.action || (req.query && req.query.action) || "";
  if (req.method === "OPTIONS") return out(200, { ok: true });
  try {
    const conn = process.env.STORAGE_CONNECTION_STRING || "";
    if (!conn) return out(500, { ok: false, error: "STORAGE_CONNECTION_STRING app setting is missing" });
    const cfg = parseConn(conn);
    if (!cfg || !cfg.name || !cfg.key) return out(500, { ok: false, error: "Could not read the storage connection string" });
    const ADMIN = process.env.ADMIN_KEY || "";
    const isAdmin = !!(ADMIN && body.adminKey === ADMIN);

    if (action === "ping") return out(200, { ok: true, time: new Date().toISOString(), ver: "v42" });
    if (action === "adminping") {
      if (!isAdmin) return out(403, { ok: false, error: "Admin key did not match" });
      return out(200, { ok: true });
    }

    // A token identifies one captain or worker. Captains get one on PIN sign-in;
    // the admin mints worker tokens. Every data action below requires one.
    let who = null;
    const tokIn = String(body.token || "").replace(/[^A-Za-z0-9]/g, "");
    if (tokIn) {
      const tent = await getEntity(cfg, "tokens", "tokens", tokIn);
      if (tent) { try { who = JSON.parse(tent.data || "{}"); } catch (e) { who = null; } }
      if (!who) return out(403, { ok: false, error: "This link is no longer active. Ask your leader for a fresh one." });
    }

    if (action === "login") {
      const bus = String(body.bus || "").replace(/[^0-9]/g, "");
      const pin = String(body.pin || "").replace(/[^0-9]/g, "");
      if (!bus || !pin) return out(400, { ok: false, error: "Missing bus or PIN" });
      await ensureTable(cfg, "attempts");
      const now = Date.now();
      const tried = await bumpAttempts(cfg, bus, now);
      if (tried === null) {
        return out(429, { ok: false, locked: true, error: "Too many wrong tries. Wait 15 minutes and try again." });
      }
      const pent = await getEntity(cfg, "pins", "pins", bus);
      let pd = {}; try { pd = pent ? (JSON.parse(pent.data || "{}") || {}) : {}; } catch (e) {}
      let ok = false;
      if (pent) {
        if (pd.salt && pd.hash) ok = sha256hex(pd.salt + ":" + pin) === pd.hash;
        else if (pd.pin) ok = pd.pin === pin; // upgrade an old plain PIN on first good use
        if (ok && !(pd.salt && pd.hash)) {
          const salt = require("crypto").randomBytes(8).toString("hex");
          await putEntity(cfg, "pins", "pins", bus, JSON.stringify({ salt: salt, hash: sha256hex(salt + ":" + pin) }));
        }
      }
      if (!ok) {
        const left = Math.max(0, 5 - tried);
        return out(200, { ok: false, error: "That PIN does not match." + (left <= 2 ? " " + left + " tries left before a 15 minute wait." : "") });
      }
      await delEntity(cfg, "attempts", "attempts", "bus" + bus);
      const token = require("crypto").randomBytes(24).toString("hex");
      await ensureTable(cfg, "tokens");
      await putEntity(cfg, "tokens", "tokens", token, JSON.stringify({ bus: bus, role: "captain", who: "", created: new Date().toISOString() }));
      return out(200, { ok: true, token: token });
    }

    if (!who && !isAdmin) return out(401, { ok: false, error: "Sign in first." });

    if (action === "setpin") {
      if (!isAdmin) return out(403, { ok: false, error: "Not authorized" });
      const pin = String(body.pin || "").replace(/[^0-9]/g, "");
      const bus = String(body.bus || "").replace(/[^0-9]/g, "");
      if (!bus) return out(400, { ok: false, error: "Missing bus" });
      await ensureTable(cfg, "pins");
      if (pin.length === 6) {
        const salt = require("crypto").randomBytes(8).toString("hex");
        await putEntity(cfg, "pins", "pins", bus, JSON.stringify({ salt: salt, hash: sha256hex(salt + ":" + pin) }));
      } else await delEntity(cfg, "pins", "pins", bus);
      await delEntity(cfg, "attempts", "attempts", "bus" + bus);
      return out(200, { ok: true });
    }

    if (action === "roster") {
      if (!isAdmin) return out(403, { ok: false, error: "Not authorized" });
      const bus = String(body.bus || "").replace(/[^0-9]/g, "");
      if (!bus) return out(400, { ok: false, error: "Missing bus" });
      await ensureTable(cfg, "workers");
      await putEntity(cfg, "workers", "workers", bus, JSON.stringify(body.roster || []));
      return out(200, { ok: true });
    }

    if (action === "addtoken") {
      if (!isAdmin) return out(403, { ok: false, error: "Not authorized" });
      const bus = String(body.bus || "").replace(/[^0-9]/g, "");
      const role = body.role === "captain" ? "captain" : "worker";
      const whoName = String(body.who || "").slice(0, 60);
      if (!bus) return out(400, { ok: false, error: "Missing bus" });
      await ensureTable(cfg, "tokens");
      const token = require("crypto").randomBytes(24).toString("hex");
      await putEntity(cfg, "tokens", "tokens", token, JSON.stringify({ bus: bus, role: role, who: whoName, created: new Date().toISOString() }));
      return out(200, { ok: true, token: token });
    }

    if (action === "listtokens") {
      if (!isAdmin) return out(403, { ok: false, error: "Not authorized" });
      await ensureTable(cfg, "tokens");
      const list = await readPartition(cfg, "tokens", "tokens");
      const tokens = list.map(function (e) {
        let d = {}; try { d = JSON.parse(e.data || "{}"); } catch (err) {}
        d.token = e.RowKey;
        return d;
      });
      return out(200, { ok: true, tokens: tokens });
    }

    if (action === "deltoken") {
      if (!isAdmin) return out(403, { ok: false, error: "Not authorized" });
      const tk = String(body.token || "").replace(/[^A-Za-z0-9]/g, "");
      if (!tk) return out(400, { ok: false, error: "Missing token" });
      await delEntity(cfg, "tokens", "tokens", tk);
      return out(200, { ok: true });
    }

    if (action === "push") {
      const bus = who ? String(who.bus).replace(/[^0-9]/g, "") : (String(body.bus || "0").replace(/[^0-9]/g, "") || "0");
      const rows = Array.isArray(body.rows) ? body.rows : [];
      await ensureTable(cfg, "visits");
      // Captains and workers file under their own token's bus. The admin may
      // stamp each row with the bus the house belongs to (row.bus); rows
      // without a stamp stay in the admin's own partition (legacy bus 0).
      const groups = {};
      rows.forEach(function (r) {
        const rk = String(r.i == null ? "" : r.i).replace(/[^0-9-]/g, "");
        if (!rk) return;
        let rb = bus;
        if (isAdmin && r.bus != null) { const rs = String(r.bus).replace(/[^0-9]/g, ""); if (rs && rs !== "0") rb = rs; }
        (groups[rb] = groups[rb] || []).push({ rk: rk, r: r });
      });
      let saved = 0;
      for (const rb of Object.keys(groups)) {
        const existing = {};
        const list = await readPartition(cfg, "visits", "b" + rb);
        list.forEach(function (e) { existing[e.RowKey] = e; });
        const jobs = [];
        groups[rb].forEach(function (g) {
          const oldEnt = existing[g.rk];
          let old = null;
          if (oldEnt) { try { old = JSON.parse(oldEnt.data || "{}"); } catch (e) { old = null; } }
          const merged = mergeRow(old, g.r);
          if (merged) {
            jobs.push(putEntity(cfg, "visits", "b" + rb, g.rk, JSON.stringify(merged)).then(function () { saved++; }));
          }
        });
        for (let i = 0; i < jobs.length; i += 8) await Promise.all(jobs.slice(i, i + 8));
      }
      if (isAdmin) {
        // a row re-filed out of the legacy bus 0 partition removes the old copy there
        const moved = [];
        Object.keys(groups).forEach(function (rb) { if (rb !== "0") groups[rb].forEach(function (g) { moved.push(g.rk); }); });
        if (moved.length) {
          const b0 = {};
          const l0 = await readPartition(cfg, "visits", "b0");
          l0.forEach(function (e) { b0[e.RowKey] = e; });
          const dels = [];
          moved.forEach(function (rk) { if (b0[rk]) dels.push(delEntity(cfg, "visits", "b0", rk)); });
          for (let i = 0; i < dels.length; i += 8) await Promise.all(dels.slice(i, i + 8));
        }
      }
      if (isAdmin && body.plan && typeof body.plan === "object") {
        await ensureTable(cfg, "plan");
        await putEntity(cfg, "plan", "plan", "plan", JSON.stringify(body.plan));
        // file the worker roster per bus so each captain pulls their own workers.
        // Every known bus gets a row, empty lists included, so moving a bus's
        // last worker elsewhere clears the old list instead of leaving it behind.
        if (Array.isArray(body.plan.roster)) {
          await ensureTable(cfg, "workers");
          const byBus = {};
          body.plan.roster.forEach(function (w) {
            if (!w || !w.id) return;
            const wb = String(w.bus || "0").replace(/[^0-9]/g, "") || "0";
            (byBus[wb] = byBus[wb] || []).push(w);
          });
          const buses = ROSTER_BUSES.slice();
          Object.keys(byBus).forEach(function (wb) { if (buses.indexOf(wb) === -1) buses.push(wb); });
          for (const wb of buses) {
            await putEntity(cfg, "workers", "workers", wb, JSON.stringify(byBus[wb] || []));
          }
        }
      }
      return out(200, { ok: true, saved: saved });
    }

    if (action === "pull") {
      let bus;
      if (who) bus = String(who.bus).replace(/[^0-9]/g, "");
      else {
        const b = body.bus;
        bus = (b === 0 || b === "0") ? "0" : String(b || "").replace(/[^0-9]/g, "");
      }
      let rows, roster;
      if (!who && bus === "0") {
        // Admin: every bus's marks merged, and the workers table grouped by bus.
        rows = [];
        const all = await readAllTable(cfg, "visits");
        all.forEach(function (e) { let d = {}; try { d = JSON.parse(e.data || "{}"); } catch (err) {} d.i = e.RowKey; rows.push(d); });
        roster = {};
        const wall = await readAllTable(cfg, "workers");
        wall.forEach(function (e) { let arr = []; try { arr = JSON.parse(e.data || "[]") || []; } catch (err) {} roster[String(e.RowKey || "")] = arr; });
      } else {
        const list = await readPartition(cfg, "visits", "b" + bus);
        rows = list.map(function (e) { let d = {}; try { d = JSON.parse(e.data || "{}"); } catch (err) {} d.i = e.RowKey; return d; });
        roster = [];
        try {
          const rEnt = await getEntity(cfg, "workers", "workers", bus);
          if (rEnt) roster = JSON.parse(rEnt.data || "[]");
        } catch (e) {}
      }
      let plan = null;
      try {
        const pEnt = await getEntity(cfg, "plan", "plan", "plan");
        if (pEnt) plan = JSON.parse(pEnt.data || "null");
      } catch (e) {}
      return out(200, { ok: true, rows: rows, roster: roster, bus: +bus, plan: plan });
    }

    return out(400, { ok: false, error: "Unknown action" });
  } catch (e) {
    return out(500, { ok: false, error: String(e && e.message || e) });
  }
};

/* ---- storage helpers (Table REST, SharedKey, no dependencies) ---- */
function parseConn(cs) {
  const parts = {};
  String(cs).split(";").forEach(function (p) { const i = p.indexOf("="); if (i > 0) parts[p.slice(0, i).trim().toLowerCase()] = p.slice(i + 1); });
  const name = parts["accountname"]; if (!name) return null;
  const suffix = parts["endpointsuffix"] || "core.windows.net";
  const table = parts["tableendpoint"] || ("https://" + name + ".table." + suffix);
  return { name: name, key: Buffer.from(parts["accountkey"], "base64"), table: table.replace(/\/+$/, "") };
}
function tableReq(cfg, method, path, bodyObj, extraHeaders) {
  const https = require("https");
  return new Promise(function (resolve, reject) {
    const date = new Date().toUTCString();
    const contentType = bodyObj ? "application/json;odata=nometadata" : "";
    const canonical = "/" + cfg.name + path.split("?")[0];
    const stringToSign = [method.toUpperCase(), "", contentType, date, canonical].join("\n");
    const sig = require("crypto").createHmac("sha256", cfg.key).update(stringToSign, "utf8").digest("base64");
    const headers = {
      "x-ms-date": date,
      "x-ms-version": "2019-02-02",
      "Accept": "application/json;odata=nometadata",
      "Authorization": "SharedKey " + cfg.name + ":" + sig
    };
    if (contentType) headers["Content-Type"] = contentType;
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;
    if (payload) headers["Content-Length"] = Buffer.byteLength(payload);
    if (extraHeaders) Object.keys(extraHeaders).forEach(function (k) { headers[k] = extraHeaders[k]; });
    const u = new URL(cfg.table + path);
    const reqOpts = { method: method, hostname: u.hostname, path: u.pathname + (u.search || ""), headers: headers };
    const rq = https.request(reqOpts, function (rs) {
      let buf = "";
      rs.on("data", function (c) { buf += c; });
      rs.on("end", function () {
        let j = null; try { j = buf ? JSON.parse(buf) : null; } catch (e) {}
        resolve({ status: rs.statusCode, headers: rs.headers, body: j, raw: buf });
      });
    });
    rq.on("error", reject);
    if (payload) rq.write(payload);
    rq.end();
  });
}
async function ensureTable(cfg, name) {
  const r = await tableReq(cfg, "POST", "/Tables", { TableName: name });
  if (r.status === 201 || r.status === 409 || r.status === 200) return;
  throw new Error("Create table " + name + " failed: HTTP " + r.status + (r.raw ? " RAW: " + String(r.raw).slice(0, 300) : ""));
}
async function putEntity(cfg, table, pk, rk, dataJson) {
  const path = "/" + table + "(PartitionKey='" + pk + "',RowKey='" + rk + "')";
  const body = { PartitionKey: pk, RowKey: rk, data: dataJson, ts: String(Date.now()) };
  const r = await tableReq(cfg, "PUT", path, body);
  if (r.status !== 204 && r.status !== 201) throw new Error("Put " + table + " failed: HTTP " + r.status + (r.raw ? " RAW: " + String(r.raw).slice(0, 300) : ""));
}
async function delEntity(cfg, table, pk, rk) {
  const path = "/" + table + "(PartitionKey='" + pk + "',RowKey='" + rk + "')";
  await tableReq(cfg, "DELETE", path, null, { "If-Match": "*" }).catch(function () {});
}
async function getEntity(cfg, table, pk, rk) {
  const path = "/" + table + "(PartitionKey='" + pk + "',RowKey='" + rk + "')";
  const r = await tableReq(cfg, "GET", path, null);
  if (r.status === 200 && r.body) { r.body._etag = (r.headers && (r.headers.etag || r.headers.ETag)) || null; return r.body; }
  return null;
}
async function readPartition(cfg, table, pk) {
  const filter = "?$filter=" + encodeURIComponent("PartitionKey eq '" + pk + "'");
  let all = [];
  let nextPK = null, nextRK = null;
  for (let i = 0; i < 50; i++) {
    let p = "/" + table + filter;
    const extras = [];
    if (nextPK) extras.push("NextPartitionKey=" + encodeURIComponent(nextPK));
    if (nextRK) extras.push("NextRowKey=" + encodeURIComponent(nextRK));
    if (extras.length) p += "&" + extras.join("&");
    const r = await tableReq(cfg, "GET", p, null);
    if (r.status === 404) return all;
    if (r.status !== 200) throw new Error("Read " + table + " failed: HTTP " + r.status + (r.raw ? " RAW: " + String(r.raw).slice(0, 300) : ""));
    if (r.body && r.body.value) all = all.concat(r.body.value);
    nextPK = r.headers["x-ms-continuation-nextpartitionkey"] || null;
    nextRK = r.headers["x-ms-continuation-nextrowkey"] || null;
    if (!nextPK && !nextRK) break;
  }
  return all;
}
// Write an entity only under a condition. With an etag: PUT with If-Match, so
// the write lands only if the row has not changed since the read. With no
// etag: create the row only if it is not there yet, through Insert Entity
// (POST), which refuses with 409 when the row already exists. Azure Tables do
// not honor If-None-Match on a replace, so a bare PUT would let simultaneous
// first writers all through. Returns true on write, false on conflict.
async function putEntityIf(cfg, table, pk, rk, data, etag) {
  if (etag) {
    const path = "/" + table + "(PartitionKey='" + pk + "',RowKey='" + rk + "')";
    const r = await tableReq(cfg, "PUT", path, data, { "If-Match": etag });
    if (r.status === 204 || r.status === 201) return true;
    if (r.status === 409 || r.status === 412) return false;
    throw new Error("Put " + table + " failed: HTTP " + r.status + (r.raw ? " RAW: " + String(r.raw).slice(0, 300) : ""));
  }
  const r = await tableReq(cfg, "POST", "/" + table, { PartitionKey: pk, RowKey: rk, data: data, ts: String(Date.now()) });
  if (r.status === 201) return true;
  if (r.status === 409) return false;
  throw new Error("Insert " + table + " failed: HTTP " + r.status + (r.raw ? " RAW: " + String(r.raw).slice(0, 300) : ""));
}
// Count one login attempt for a bus BEFORE the PIN is checked. Optimistic
// concurrency (If-Match on the attempts row) means simultaneous guesses each
// get their own count instead of all reading the same one and slipping past
// the limit. Returns the new count, or null when the bus is locked (more than
// 5 tries inside 15 minutes).
async function bumpAttempts(cfg, bus, now) {
  const rk = "bus" + bus;
  for (let i = 0; i < 6; i++) {
    let ent = null;
    try { ent = await getEntity(cfg, "attempts", "attempts", rk); } catch (e) { ent = null; }
    let att = {};
    if (ent) { try { att = JSON.parse(ent.data || "{}") || {}; } catch (e) { att = {}; } }
    const expired = ent && att.first && now - att.first >= 15 * 60 * 1000;
    if (ent && !expired) {
      // Existing live window: raise the count under If-Match, so simultaneous
      // guesses each get their own count instead of all reading the same one.
      const next = { count: (att.count || 0) + 1, first: att.first || now };
      if (next.count > 5) return null;
      let okW = false;
      try { okW = await putEntityIf(cfg, "attempts", "attempts", rk, JSON.stringify(next), ent._etag || null); } catch (e) { okW = false; }
      if (okW) return next.count;
      continue; // someone else wrote first: read again and retry
    }
    if (ent && expired) {
      // Window over: reset to one try under If-Match (the row exists).
      let okW = false;
      try { okW = await putEntityIf(cfg, "attempts", "attempts", rk, JSON.stringify({ count: 1, first: now }), ent._etag || null); } catch (e) { okW = false; }
      if (okW) return 1;
      continue;
    }
    // No row yet: Insert Entity refuses with 409 when a simultaneous guess
    // created it first, and the next pass takes the If-Match path above.
    let okW = false;
    try { okW = await putEntityIf(cfg, "attempts", "attempts", rk, JSON.stringify({ count: 1, first: now }), null); } catch (e) { okW = false; }
    if (okW) return 1;
  }
  return null; // could not get a clean write under contention: fail closed
}
// Read every row of a table across all partitions (paged). Used by the admin
// pull, which returns the whole picture instead of one bus's partition.
async function readAllTable(cfg, table) {
  let all = [];
  let nextPK = null, nextRK = null;
  for (let i = 0; i < 100; i++) {
    let p = "/" + table;
    const extras = [];
    if (nextPK) extras.push("NextPartitionKey=" + encodeURIComponent(nextPK));
    if (nextRK) extras.push("NextRowKey=" + encodeURIComponent(nextRK));
    if (extras.length) p += "?" + extras.join("&");
    const r = await tableReq(cfg, "GET", p, null);
    if (r.status === 404) return all;
    if (r.status !== 200) throw new Error("Read " + table + " failed: HTTP " + r.status + (r.raw ? " RAW: " + String(r.raw).slice(0, 300) : ""));
    if (r.body && r.body.value) all = all.concat(r.body.value);
    nextPK = r.headers["x-ms-continuation-nextpartitionkey"] || null;
    nextRK = r.headers["x-ms-continuation-nextrowkey"] || null;
    if (!nextPK && !nextRK) break;
  }
  return all;
}
function sha256hex(s) { return require("crypto").createHash("sha256").update(String(s), "utf8").digest("hex"); }
function mergeRow(old, r) {
  const cur = old || {};
  const logs = [];
  const have = {};
  (cur.log || []).concat(r.log || []).forEach(function (e) {
    const key = (e && (e.d || "")) + "|" + (e && e.o || "") + "|" + (e && e.t || 0) + "|" + (e && e.who || "");
    if (!have[key]) { have[key] = 1; logs.push(e); }
  });
  let best = null;
  logs.forEach(function (e) { if (!best || ((e.t || 0) > (best.t || 0))) best = e; });
  const out = {
    st: best ? best.o : (r.st || cur.st || ""),
    log: logs.sort(function (a, b) { return (a.t || 0) - (b.t || 0); }),
    note: (r.mts && r.note != null) ? r.note : (cur.note || r.note || ""),
    hn: (r.mts && r.hn) ? r.hn : (cur.hn || r.hn || ""),
    hz: (r.mts && r.hz) ? r.hz : (cur.hz || r.hz || ""),
    sg: (r.mts && r.sg) ? r.sg : (cur.sg || r.sg || null),
    mts: Math.max(r.mts || 0, cur.mts || 0)
  };
  const before = JSON.stringify(cur), after = JSON.stringify(out);
  return before === after ? null : out;
}
