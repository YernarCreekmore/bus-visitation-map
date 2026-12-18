// Azure Function "visits" - zero-dependency Node HTTP trigger for the bus visitation map.
// Paste this whole file into the function's Code + Test editor (replaces the starter code).
//
// App settings required (Function App > Environment variables):
//   STORAGE_CONNECTION_STRING - your storage account's connection string (Access keys blade)
//   ADMIN_KEY                 - any long random text only the super admin knows
//
// POST JSON body decides the action:
//   {"action":"ping"}                                        -> {"ok":true}
//   {"action":"push","bus":8,"rows":[{i,st,log,note,hn,hz,sg,mts}]} -> {"ok":true,"saved":N}
//   All visit rows share one partition ("all"); the bus field only picks the roster. 
//   {"action":"pull","bus":8}                                -> {"ok":true,"rows":[...],"roster":[...]}
//   {"action":"verify","bus":8,"pin":"123456"}               -> {"ok":true} or {"ok":false}
//   {"action":"setpin","bus":8,"pin":"123456","adminKey":"..."}     -> {"ok":true}
//   {"action":"roster","bus":8,"roster":[...],"pin":"123456"}       -> {"ok":true}
//
// Tables used: visits, pins, workers - created automatically on first use.
// Rows merge by timestamp on the server: a phone can only overwrite a house it
// actually changed, so two phones editing different houses never clobber each other.

module.exports = async function (context, req) {
  const H = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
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

    if (action === "ping") return out(200, { ok: true, time: new Date().toISOString() });

    if (action === "setpin") {
      const adminKey = process.env.ADMIN_KEY || "";
      if (!adminKey || body.adminKey !== adminKey) return out(403, { ok: false, error: "Admin key did not match" });
      const pin = String(body.pin || "").replace(/[^0-9]/g, "");
      const bus = String(body.bus || "").replace(/[^0-9]/g, "");
      if (!bus) return out(400, { ok: false, error: "Missing bus" });
      await ensureTable(cfg, "pins");
      if (pin.length === 6) await putEntity(cfg, "pins", "pins", bus, JSON.stringify({ pin: pin }));
      else await delEntity(cfg, "pins", "pins", bus);
      return out(200, { ok: true });
    }

    if (action === "verify") {
      const bus = String(body.bus || "").replace(/[^0-9]/g, "");
      const pin = String(body.pin || "").replace(/[^0-9]/g, "");
      const ent = await getEntity(cfg, "pins", "pins", bus);
      if (!ent) return out(200, { ok: false, error: "no pin set" });
      let d = {}; try { d = JSON.parse(ent.data || "{}"); } catch (e) {}
      return out(200, { ok: d.pin === pin });
    }

    if (action === "roster") {
      const bus = String(body.bus || "").replace(/[^0-9]/g, "");
      if (!bus) return out(400, { ok: false, error: "Missing bus" });
      const adminKey = process.env.ADMIN_KEY || "";
      const authed = (adminKey && body.adminKey === adminKey) || (await pinOk(cfg, bus, body.pin));
      if (!authed) return out(403, { ok: false, error: "Not authorized" });
      await ensureTable(cfg, "workers");
      await putEntity(cfg, "workers", "workers", bus, JSON.stringify(body.roster || []));
      return out(200, { ok: true });
    }

    if (action === "push") {
      const bus = String(body.bus || "").replace(/[^0-9]/g, "");
      const rows = Array.isArray(body.rows) ? body.rows : [];
      await ensureTable(cfg, "visits");
      const existing = {};
      const list = await readPartition(cfg, "visits", "all");
      list.forEach(function (e) { existing[e.RowKey] = e; });
      let saved = 0;
      const jobs = [];
      rows.forEach(function (r) {
        const rk = String(r.i == null ? "" : r.i).replace(/[^0-9-]/g, "");
        if (!rk) return;
        const oldEnt = existing[rk];
        let old = null;
        if (oldEnt) { try { old = JSON.parse(oldEnt.data || "{}"); } catch (e) { old = null; } }
        const merged = mergeRow(old, r);
        if (merged) {
          jobs.push(putEntity(cfg, "visits", "all", rk, JSON.stringify(merged)).then(function () { saved++; }));
        }
      });
      for (let i = 0; i < jobs.length; i += 8) await Promise.all(jobs.slice(i, i + 8));
      return out(200, { ok: true, saved: saved });
    }

    if (action === "pull") {
      const bus = String(body.bus || "").replace(/[^0-9]/g, "");
      const list = await readPartition(cfg, "visits", "all");
      const rows = list.map(function (e) { let d = {}; try { d = JSON.parse(e.data || "{}"); } catch (err) {} d.i = e.RowKey; return d; });
      let roster = [];
      try {
        const rEnt = await getEntity(cfg, "workers", "workers", bus);
        if (rEnt) roster = JSON.parse(rEnt.data || "[]");
      } catch (e) {}
      return out(200, { ok: true, rows: rows, roster: roster });
    }

    return out(400, { ok: false, error: "Unknown action" });
  } catch (e) {
    return out(500, { ok: false, error: String(e && e.message || e) });
  }
};

/* ---- storage helpers (Table REST, SharedKeyLite, no dependencies) ---- */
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
    const canonical = "/" + cfg.name + path;
    // Table service SharedKeyLite string-to-sign is exactly two lines: Date + CanonicalizedResource (Azure "Authorize with Shared Key", Table service / Shared Key Lite section).
    const stringToSign = date + "\n" + canonical;
    const sig = require("crypto").createHmac("sha256", cfg.key).update(stringToSign, "utf8").digest("base64");
    const headers = {
      "x-ms-date": date,
      "x-ms-version": "2019-02-02",
      "Accept": "application/json;odata=nometadata",
      "Authorization": "SharedKeyLite " + cfg.name + ":" + sig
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
        resolve({ status: rs.statusCode, headers: rs.headers, body: j });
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
  throw new Error("Create table " + name + " failed: HTTP " + r.status + (r.body && (r.body.message || r.body["odata.error"] && ((r.body["odata.error"].code || "") + " " + ((r.body["odata.error"].message || {}).value || ""))) ? ": " + (r.body.message || (r.body["odata.error"].code + " " + (r.body["odata.error"].message || {}).value)) : ""));
}
async function putEntity(cfg, table, pk, rk, dataJson) {
  const path = "/" + table + "(PartitionKey='" + pk + "',RowKey='" + rk + "')";
  const body = { PartitionKey: pk, RowKey: rk, data: dataJson, ts: String(Date.now()) };
  const r = await tableReq(cfg, "PUT", path, body);
  if (r.status !== 204 && r.status !== 201) throw new Error("Put " + table + " failed: HTTP " + r.status + (r.body && (r.body.message || (r.body["odata.error"] && ((r.body["odata.error"].code || "") + " " + ((r.body["odata.error"].message || {}).value || "")))) ? ": " + (r.body.message || (r.body["odata.error"].code + " " + (r.body["odata.error"].message || {}).value)) : ""));
}
async function delEntity(cfg, table, pk, rk) {
  const path = "/" + table + "(PartitionKey='" + pk + "',RowKey='" + rk + "')";
  await tableReq(cfg, "DELETE", path, null, { "If-Match": "*" }).catch(function () {});
}
async function getEntity(cfg, table, pk, rk) {
  const path = "/" + table + "(PartitionKey='" + pk + "',RowKey='" + rk + "')";
  const r = await tableReq(cfg, "GET", path, null);
  if (r.status === 200 && r.body) return r.body;
  return null;
}
async function readPartition(cfg, table, pk) {
  const path = "/" + table + "(PartitionKey='" + pk + "')";
  let all = [];
  let nextRK = null;
  for (let i = 0; i < 20; i++) {
    const p = nextRK ? path + "(PartitionKey='" + pk + "',RowKey='" + nextRK + "')" : path;
    const r = await tableReq(cfg, "GET", p, null);
    if (r.status !== 200) break;
    if (r.body && r.body.value) all = all.concat(r.body.value);
    nextRK = r.headers["x-ms-continuation-nextrowkey"];
    if (!nextRK) break;
  }
  return all;
}
function pinOk(cfg, bus, pin) {
  return getEntity(cfg, "pins", "pins", String(bus).replace(/[^0-9]/g, "")).then(function (ent) {
    if (!ent) return false;
    try { return JSON.parse(ent.data || "{}").pin === String(pin || "").replace(/[^0-9]/g, ""); } catch (e) { return false; }
  });
}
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
