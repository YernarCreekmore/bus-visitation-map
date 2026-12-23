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
//   {"action":"push","rows":[{i,st,log,note,hn,hz,sg,mts,cleared}]} -> {"ok":true,"saved":N}  (token or admin)
//   {"action":"pull","bus":8}                                    -> {"ok":true,"rows":[...],"roster":[...]}  (token or admin)
//   {"action":"setpin","bus":8,"pin":"123456","adminKey":"..."}  -> {"ok":true}   (admin; stores salted hash)
//   {"action":"roster","bus":8,"roster":[...],"adminKey":"..."}  -> {"ok":true}   (admin)
//   {"action":"addtoken","bus":8,"role":"worker","who":"Dana","adminKey":"..."} -> {"ok":true,"token":"..."}  (admin)
//   {"action":"listtokens","adminKey":"..."}                     -> {"ok":true,"tokens":[...]}  (admin)
//   {"action":"deltoken","token":"...","adminKey":"..."}         -> {"ok":true}   (admin)
//
// Tables used: visits, pins, attempts, tokens, workers - created automatically on first use.
// Rows merge by timestamp on the server: a phone can only overwrite a house it
// actually changed, so two phones editing different houses never clobber each other.
// A row sent with cleared:1 is a tombstone: it wipes that house's visit content
// (status, history, note, signup) but keeps the keyed house number, so a cleared
// house stays cleared on every device instead of coming back on the next pull.
// A newer normal row revives the house; older pushes against a tombstone are ignored.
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

    if (action === "ping") return out(200, { ok: true, time: new Date().toISOString() });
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
      let att = {};
      try { const ae = await getEntity(cfg, "attempts", "attempts", "bus" + bus); if (ae) att = JSON.parse(ae.data || "{}") || {}; } catch (e) {}
      if ((att.count || 0) >= 5 && now - (att.first || 0) < 15 * 60 * 1000) {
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
        if (!(att.count || 0) || now - (att.first || 0) >= 15 * 60 * 1000) att = { count: 1, first: now };
        else att.count = (att.count || 0) + 1;
        await putEntity(cfg, "attempts", "attempts", "bus" + bus, JSON.stringify(att));
        const left = Math.max(0, 5 - (att.count || 0));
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
      const existing = {};
      const list = await readPartition(cfg, "visits", "b" + bus);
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
          jobs.push(putEntity(cfg, "visits", "b" + bus, rk, JSON.stringify(merged)).then(function () { saved++; }));
        }
      });
      for (let i = 0; i < jobs.length; i += 8) await Promise.all(jobs.slice(i, i + 8));
      return out(200, { ok: true, saved: saved });
    }

    if (action === "pull") {
      let bus;
      if (who) bus = String(who.bus).replace(/[^0-9]/g, "");
      else {
        const b = body.bus;
        bus = (b === 0 || b === "0") ? "0" : String(b || "").replace(/[^0-9]/g, "");
      }
      const list = await readPartition(cfg, "visits", "b" + bus);
      const rows = list.map(function (e) { let d = {}; try { d = JSON.parse(e.data || "{}"); } catch (err) {} d.i = e.RowKey; return d; });
      let roster = [];
      try {
        const rEnt = await getEntity(cfg, "workers", "workers", bus);
        if (rEnt) roster = JSON.parse(rEnt.data || "[]");
      } catch (e) {}
      return out(200, { ok: true, rows: rows, roster: roster, bus: +bus });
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
  throw new Error("Create table " + name + " failed: HTTP " + r.status + (r.body ? " " + JSON.stringify(r.body).slice(0, 160) : ""));
}
async function putEntity(cfg, table, pk, rk, dataJson) {
  const path = "/" + table + "(PartitionKey='" + pk + "',RowKey='" + rk + "')";
  const body = { PartitionKey: pk, RowKey: rk, data: dataJson, ts: String(Date.now()) };
  const r = await tableReq(cfg, "PUT", path, body);
  if (r.status !== 204 && r.status !== 201) throw new Error("Put " + table + " failed: HTTP " + r.status + (r.body ? " " + JSON.stringify(r.body).slice(0, 160) : ""));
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
    if (r.status !== 200) throw new Error("Read " + table + " failed: HTTP " + r.status + (r.body ? " " + JSON.stringify(r.body).slice(0, 160) : ""));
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
  // Newer clear wins: store a bare tombstone (house number is kept).
  if (r.cleared && (r.mts || 0) >= (cur.mts || 0)) {
    const newer = (r.mts || 0) > (cur.mts || 0);
    const out = {
      st: "", log: [], note: "",
      hn: newer ? (r.hn || cur.hn || "") : (cur.hn || r.hn || ""),
      hz: newer ? (r.hz || cur.hz || "") : (cur.hz || r.hz || ""),
      sg: null, mts: r.mts || 0, cleared: 1
    };
    return JSON.stringify(cur) === JSON.stringify(out) ? null : out;
  }
  // Older or equal push against an existing tombstone changes nothing.
  if (cur.cleared && (r.mts || 0) <= (cur.mts || 0)) return null;
  const logs = [];
  const have = {};
  (cur.log || []).concat(r.log || []).forEach(function (e) {
    const key = (e && (e.d || "")) + "|" + (e && e.o || "") + "|" + (e && e.t || 0) + "|" + (e && e.who || "");
    if (!have[key]) { have[key] = 1; logs.push(e); }
  });
  let best = null;
  logs.forEach(function (e) { if (!best || ((e.t || 0) > (best.t || 0))) best = e; });
  // The side with the newer edit wins a field, but an empty value never wipes a filled one.
  const takeR = (r.mts || 0) >= (cur.mts || 0);
  const pick = (rv, cv) => ((takeR ? (rv || cv) : (cv || rv)) || "");
  const out = {
    st: best ? best.o : (((takeR ? (r.st || cur.st) : (cur.st || r.st)) || "")),
    log: logs.sort(function (a, b) { return (a.t || 0) - (b.t || 0); }),
    note: pick(r.note, cur.note),
    hn: pick(r.hn, cur.hn),
    hz: pick(r.hz, cur.hz),
    sg: (takeR ? (r.sg || cur.sg) : (cur.sg || r.sg)) || null,
    mts: Math.max(r.mts || 0, cur.mts || 0)
  };
  const before = JSON.stringify(cur), after = JSON.stringify(out);
  return before === after ? null : out;
}
