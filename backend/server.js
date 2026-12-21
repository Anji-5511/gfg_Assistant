"use strict";
// Proxy for AI Page Assistant. Zero dependencies (Node 18+).
//
// Why it exists: the Gemini API key stays HERE, on the server, instead of inside the
// browser. The extension sends { system, contents, schema } with a shared access token;
// this server checks the token, limits size and rate, adds the key and calls Gemini.
//
// It never logs request or response bodies (they contain page text).

const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// ---------------------------------------------------------------- config (.env, no dotenv needed)
function loadEnvFile(file) {
  try {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || line.trim().startsWith("#")) continue;
      const v = m[2].replace(/^(['"])(.*)\1$/, "$2");
      if (process.env[m[1]] === undefined) process.env[m[1]] = v;
    }
  } catch { /* no .env file: rely on real environment variables */ }
}
loadEnvFile(path.join(__dirname, ".env"));

const CONFIG = {
  host: process.env.HOST || "127.0.0.1",
  port: parseInt(process.env.PORT || "8787", 10),
  geminiKey: process.env.GEMINI_API_KEY || "",
  token: process.env.EXTENSION_TOKEN || "",
  origins: (process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean),
  ratePerMin: parseInt(process.env.RATE_LIMIT_PER_MIN || "30", 10),
  models: (process.env.GEMINI_MODELS ||
    "gemini-3-flash-preview,gemini-3.1-flash-lite,gemini-flash-lite-latest,gemini-flash-latest,gemini-3.5-flash")
    .split(",").map((s) => s.trim()).filter(Boolean),
  maxBody: 256 * 1024,
  upstreamTimeoutMs: 45000
};

const LIMITS = { system: 20000, contents: 30, text: 60000, schema: 8000 };

// ---------------------------------------------------------------- helpers
function corsHeaders(req) {
  const origin = req.headers.origin;
  if (!origin) return {};
  const ok = CONFIG.origins.length ? CONFIG.origins.includes(origin) : origin.startsWith("chrome-extension://");
  if (!ok) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Max-Age": "600",
    Vary: "Origin"
  };
}

function send(req, res, status, body, extra) {
  const data = JSON.stringify(body);
  res.writeHead(status, Object.assign({
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  }, corsHeaders(req), extra));
  res.end(data);
}
const fail = (req, res, status, code, message, extra) => send(req, res, status, { error: { code, message } }, extra);

function tokenOk(header) {
  const m = /^Bearer\s+(.+)$/i.exec(header || "");
  if (!m) return false;
  const a = crypto.createHash("sha256").update(m[1]).digest();
  const b = crypto.createHash("sha256").update(CONFIG.token).digest();
  return crypto.timingSafeEqual(a, b);
}

// simple sliding-window limiter, per client address
const hits = new Map();
function rateLimited(key) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < 60000);
  if (list.length >= CONFIG.ratePerMin) { hits.set(key, list); return Math.ceil((60000 - (now - list[0])) / 1000); }
  list.push(now);
  hits.set(key, list);
  return 0;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < 60000)) hits.delete(k); }, 60000).unref();

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let done = false;
    const chunks = [];
    req.on("data", (c) => {
      if (done) return; // keep draining so the client can still receive our answer
      size += c.length;
      if (size > CONFIG.maxBody) {
        done = true;
        reject(Object.assign(new Error("Request too large."), { status: 413 }));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => { if (!done) resolve(Buffer.concat(chunks).toString("utf8")); });
    req.on("error", (e) => { if (!done) reject(e); });
  });
}

/** Validate the client request; returns a clean object or throws {status, message}. */
function validate(body) {
  const bad = (m) => Object.assign(new Error(m), { status: 400 });
  if (!body || typeof body !== "object") throw bad("Body must be a JSON object.");
  if (typeof body.system !== "string" || !body.system || body.system.length > LIMITS.system) throw bad("Invalid 'system'.");
  if (!Array.isArray(body.contents) || !body.contents.length || body.contents.length > LIMITS.contents) throw bad("Invalid 'contents'.");
  const contents = body.contents.map((c) => {
    if (!c || (c.role !== "user" && c.role !== "model") || typeof c.text !== "string" || c.text.length > LIMITS.text) throw bad("Invalid message in 'contents'.");
    return { role: c.role, parts: [{ text: c.text }] };
  });
  let schema;
  if (body.schema !== undefined) {
    if (!body.schema || typeof body.schema !== "object" || Array.isArray(body.schema) || JSON.stringify(body.schema).length > LIMITS.schema) throw bad("Invalid 'schema'.");
    schema = body.schema;
  }
  const t = Number(body.temperature);
  const temperature = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0.2;
  return { system: body.system, contents, schema, temperature };
}

async function callGemini(model, req) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CONFIG.upstreamTimeoutMs);
  try {
    const generationConfig = { responseMimeType: "application/json", temperature: req.temperature };
    if (req.schema) generationConfig.responseSchema = req.schema;
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": CONFIG.geminiKey },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: req.system }] }, contents: req.contents, generationConfig }),
      signal: ctrl.signal
    });
    if (!res.ok) throw Object.assign(new Error("upstream " + res.status), { upstreamStatus: res.status });
    const data = await res.json();
    const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
    const text = parts.filter((p) => !p.thought).map((p) => p.text || "").join("");
    if (!text) throw Object.assign(new Error("empty"), { upstreamStatus: 502 });
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

async function generate(req) {
  let last = null;
  for (const model of CONFIG.models) {
    try {
      return { model, result: await callGemini(model, req) };
    } catch (e) {
      last = e;
      if (e.upstreamStatus === 401 || e.upstreamStatus === 403) break; // bad server key: other models will not help
    }
  }
  throw last || new Error("no models configured");
}

// ---------------------------------------------------------------- server
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (req.method === "OPTIONS") { res.writeHead(204, corsHeaders(req)); res.end(); return; }
    if (req.method === "GET" && url.pathname === "/health") { send(req, res, 200, { ok: true }); return; }
    if (!(req.method === "POST" && url.pathname === "/api/generate")) { fail(req, res, 404, "not_found", "Not found."); return; }

    if (req.headers.origin && !corsHeaders(req)["Access-Control-Allow-Origin"]) { fail(req, res, 403, "origin", "Origin not allowed."); return; }
    if (!tokenOk(req.headers.authorization)) { fail(req, res, 401, "auth", "Missing or wrong access token."); return; }
    const wait = rateLimited(req.socket.remoteAddress || "unknown");
    if (wait) { fail(req, res, 429, "rate_limit", "Too many requests.", { "Retry-After": String(wait) }); return; }
    if (!/^application\/json/i.test(req.headers["content-type"] || "")) { fail(req, res, 415, "type", "Send application/json."); return; }
    if (parseInt(req.headers["content-length"] || "0", 10) > CONFIG.maxBody) { fail(req, res, 413, "too_large", "Request too large.", { Connection: "close" }); return; }

    let parsed;
    try { parsed = validate(JSON.parse(await readBody(req))); }
    catch (e) { fail(req, res, e.status || 400, "bad_request", e.status ? e.message : "Body is not valid JSON."); return; }

    try {
      send(req, res, 200, await generate(parsed));
    } catch (e) {
      const s = e.upstreamStatus;
      if (s === 429) fail(req, res, 429, "rate_limit", "Gemini is rate-limiting this server.", { "Retry-After": "30" });
      else if (s === 401 || s === 403) fail(req, res, 502, "upstream_auth", "The server's Gemini key was rejected. Check GEMINI_API_KEY.");
      else fail(req, res, 502, "upstream", "The AI service failed. Try again.");
    }
  } catch {
    if (!res.headersSent) fail(req, res, 500, "internal", "Internal error.");
  }
});

function start() {
  if (!CONFIG.geminiKey) { console.error("GEMINI_API_KEY is not set (see .env.example)."); process.exit(1); }
  if (CONFIG.token.length < 16) { console.error("EXTENSION_TOKEN must be set and at least 16 characters (see .env.example)."); process.exit(1); }
  server.listen(CONFIG.port, CONFIG.host, () => {
    console.log("AI Page Assistant backend listening on http://" + CONFIG.host + ":" + CONFIG.port);
    if (CONFIG.host !== "127.0.0.1" && CONFIG.host !== "localhost") console.log("Reminder: put this behind HTTPS before exposing it.");
  });
}

if (require.main === module) start();
module.exports = { server, validate, CONFIG };
