// Opens the real frontend in a headless Chrome, with a fake backend and a fake
// Python worker. No API key, no internet and no running server are needed.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "frontend");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" };

// Counts its runs, so a test can see whether it is still the same worker.
const FAKE_WORKER = `
let runs = 0;
self.onmessage = ({ data }) => {
  const post = (msg) => self.postMessage({ id: data.id, ...msg });
  if (data.type === "complete") return post({ type: "complete", items: [] });
  runs += 1;
  post({ type: "running" });
  if (data.code.includes("input(")) post({ type: "prompt", text: "name: " });
  post({ type: "stdout", text: "run " + runs + "\\n" });
  if (!data.code.includes("forever")) setTimeout(() => post({ type: "done", vars: "df: DataFrame, 3 rows, columns: age" }), 150);
};`;

const FAKE_GOOGLE = `window.google = { accounts: { id: {
  initialize() {}, renderButton(el) { el.textContent = "Sign in with Google"; } } } };`;

export const MODELS = [
  { id: "default", provider: "nvidia", label: "Default (NVIDIA)" },
  { id: "openai/gpt-oss-20b", provider: "groq", label: "GPT-OSS 20B (Groq)" },
];

export function sse(...events) {
  return { type: "text/event-stream", body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") };
}

// One browser per test file; every test gets its own clean context in it.
const browserReady = chromium.launch({ channel: "chrome", headless: true });
after(async () => (await browserReady).close());

/**
 * t: the test context, so everything is closed even when the test fails.
 * api: { "/path": (request body, request) => [status, object or sse()], or a promise of it }
 * Returns { page, open, calls, dialogs, gateShown }.
 */
export async function openApp(t, { api = {}, auth = false, config = {}, storage = {} } = {}) {
  const calls = [];
  let nonces = 0;
  const routes = {
    "/api/auth/config": () => [200, {
      google_client_id: auth ? "client" : "", google_nonce: auth ? "nonce-" + ++nonces : "", require_auth: auth,
      github_configured: true, github_private_supported: false, groq_configured: false, completion_models: MODELS, ...config,
    }],
    "/api/auth/logout": () => [200, { ok: true }],
    "/auth/github/logout": () => [200, { ok: true }],
    "/auth/github/me": () => [200, { login: "student-gh" }],
    "/api/complete": () => [200, { completion: "" }],
    ...api,
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", async () => {
      const send = (status, type, content) => {
        res.writeHead(status, {
          "Content-Type": type,
          "Cross-Origin-Opener-Policy": "same-origin",
          "Cross-Origin-Embedder-Policy": "require-corp",
        });
        res.end(content);
      };
      if (routes[url.pathname]) {
        const json = body ? JSON.parse(body) : null;
        calls.push({ path: url.pathname, body: json });
        const [status, answer] = await routes[url.pathname](json, req);
        if (answer.type === "text/event-stream") return send(status, answer.type, answer.body);
        return send(status, "application/json", JSON.stringify(answer));
      }
      if (url.pathname === "/pyodide-worker.js") return send(200, "text/javascript", FAKE_WORKER);
      const file = path.join(FRONTEND, path.normalize(url.pathname === "/" ? "/index.html" : url.pathname));
      if (!file.startsWith(FRONTEND) || !fs.existsSync(file)) return send(404, "text/plain", "");
      return send(200, TYPES[path.extname(file)] || "text/plain", fs.readFileSync(file));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const context = await (await browserReady).newContext({ viewport: { width: 1280, height: 850 } });
  context.setDefaultTimeout(8000);
  const crossOrigin = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Cross-Origin-Resource-Policy": "cross-origin" };
  await context.route((url) => url.hostname !== "127.0.0.1", (route) => {
    const { hostname } = new URL(route.request().url());
    if (hostname === "accounts.google.com") {
      return route.fulfill({ headers: crossOrigin, contentType: "text/javascript", body: FAKE_GOOGLE });
    }
    if (hostname === "wandbox.org") {
      return route.fulfill({ headers: crossOrigin, contentType: "application/json", body: JSON.stringify({ status: "0", program_output: "Hello!\n" }) });
    }
    return route.abort();
  });

  const errors = [];
  t.after(async () => {
    await context.close();
    server.close();
    if (errors.length) throw new Error("Errors on the page: " + errors.join("; "));
  });
  const page = await context.newPage();
  page.on("pageerror", (err) => errors.push(err.message));
  // Dialogs are answered from this list; "OK" with no text when it is empty.
  const dialogs = { answers: [], seen: [] };
  page.on("dialog", (dialog) => {
    dialogs.seen.push(dialog.message());
    const answer = dialogs.answers.length ? dialogs.answers.shift() : "";
    return answer === null ? dialog.dismiss() : dialog.accept(answer);
  });

  await page.goto(base + "/ieee-cs-logo.png");
  await page.evaluate((items) => Object.entries(items).forEach(([k, v]) => localStorage.setItem(k, v)), storage);

  const open = async (hash = "") => {
    await page.goto("about:blank"); // a change of #hash alone would not reload the page
    await page.goto(`${base}/?api=${encodeURIComponent(base)}${hash}`);
    await page.waitForFunction(() => {
      const gate = document.getElementById("loginGate");
      return gate.classList.contains("hidden") || document.getElementById("googleBtn").textContent
        || !document.getElementById("loginError").classList.contains("hidden");
    });
  };
  await open();
  return {
    page, open, calls, dialogs,
    gateShown: () => page.locator("#loginGate").isVisible(),
  };
}
