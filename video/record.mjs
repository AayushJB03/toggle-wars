// Records the Flag Lens demo with no human: drives code-server (real VS Code + the
// extension) on the acme-shop project, the self-hosted Flagsmith dashboard, and title
// cards, holding each beat for its narration. Writes per-tab videos + out/timeline.json.
// Needs: docker compose up (Flagsmith), the flaglens-code container, out/audio from TTS.
import { chromium } from "playwright";
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, cpSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { fetchFlags, toggleFlag } = require("../extension/flags.js");
const settings = JSON.parse(readFileSync("../demo/.vscode/settings.json", "utf8"));
// FLAGSMITH_URL lets the recording use a Flagsmith on another port (see compose.port8001.yml).
const cfg = { url: process.env.FLAGSMITH_URL ?? "http://localhost:8000", token: settings["flagLens.token"], projectId: settings["flagLens.projectId"] };
const durations = JSON.parse(readFileSync("out/audio/durations.json", "utf8"));
const LEAD = 0.5, TAIL = 0.7; // seconds of breathing room around each line
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

// Fresh acme-shop every run (the demo edits files). Empty the bind-mounted dir in place.
for (const e of readdirSync("workspace")) rmSync(`workspace/${e}`, { recursive: true, force: true });
cpSync("project-template", "workspace", { recursive: true });
mkdirSync("workspace/.vscode", { recursive: true });
writeFileSync("workspace/.vscode/settings.json", JSON.stringify({
  "flagLens.url": cfg.url.replace("localhost", "host.docker.internal"), // the extension runs inside the container
  "flagLens.token": cfg.token,
  "flagLens.projectId": cfg.projectId,
}, null, 2));

// Put flags in the state the script expects: only new_checkout drifts.
async function setFlag(name, env, enabled) {
  const s = (await fetchFlags(cfg)).byFlag[name].find((x) => x.env === env);
  if (s.enabled !== enabled) await toggleFlag(cfg, s);
}
await setFlag("new_checkout", "Production", false);
await setFlag("beta_search", "Staging", false);
const flags = await fetchFlags(cfg);
const prod = flags.byFlag.new_checkout.find((s) => s.env === "Production");
const dashFeatures = `${cfg.url}/project/${cfg.projectId}/environment/${prod.apiKey}/features`;

rmSync("out/raw", { recursive: true, force: true });
mkdirSync("out/raw", { recursive: true });
const browser = await chromium.launch();
// 1440x810 recorded and scaled to 1080p by stitch.mjs: every UI 1.33x larger, readable on YouTube.
const context = await browser.newContext({
  viewport: { width: 1440, height: 810 },
  colorScheme: "dark",
  recordVideo: { dir: "out/raw", size: { width: 1440, height: 810 } },
});
// Headless video has no cursor: draw one that follows the mouse and pulses on click.
await context.addInitScript(() => {
  addEventListener("DOMContentLoaded", () => {
    const c = document.createElement("div");
    c.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;width:22px;height:22px;left:-40px;top:-40px;" +
      "border-radius:50%;background:rgba(255,255,255,.9);border:3px solid #7b61ff;box-shadow:0 0 0 6px rgba(123,97,255,.25);" +
      "transform:translate(-50%,-50%);transition:transform .12s";
    document.documentElement.appendChild(c);
    addEventListener("mousemove", (e) => { c.style.left = e.clientX + "px"; c.style.top = e.clientY + "px"; }, true);
    addEventListener("mousedown", () => { c.style.transform = "translate(-50%,-50%) scale(.6)"; }, true);
    addEventListener("mouseup", () => { c.style.transform = "translate(-50%,-50%)"; }, true);
  });
});

const pages = {}, born = {};
async function open(name) {
  pages[name] = await context.newPage();
  born[name] = Date.now();
  return pages[name];
}
const t = (name) => (Date.now() - born[name]) / 1000;

// --- helpers -------------------------------------------------------------------------
async function glide(page, x, y, steps = 30) { await page.mouse.move(x, y, { steps }); }
async function center(locator) {
  const b = await locator.boundingBox();
  return [b.x + b.width / 2, b.y + b.height / 2];
}
async function pointAt(page, locator, dx = 0) { const [x, y] = await center(locator); await glide(page, x + dx, y); }
async function clickOn(page, locator) { await pointAt(page, locator); await sleep(0.25); await page.mouse.click(...(await center(locator))); }

// --- set up every tab off-camera -------------------------------------------------
const card = await open("card");
const cardUrl = new URL("card.html", import.meta.url).href;

const dash = await open("dash");
await dash.goto(`${cfg.url}/login`);
await dash.fill("#email", process.env.ADMIN_EMAIL ?? "admin@example.com");
await dash.fill("#password", process.env.ADMIN_PASSWORD ?? "toggle-wars-dev");
await dash.click("#login-btn");
await dash.waitForURL(/project|organisation/, { timeout: 30000 });
await dash.goto(dashFeatures);
await dash.getByText("new_checkout").first().waitFor();
// Center of the visible dashboard toggle on the same row as a flag's name.
async function toggleOf(name) {
  return dash.evaluate((n) => {
    const label = [...document.querySelectorAll("*")].find((e) => !e.childElementCount && e.textContent.trim() === n);
    const ly = label.getBoundingClientRect().y;
    const sw = [...document.querySelectorAll("button.rc-switch")].map((e) => e.getBoundingClientRect()).filter((r) => r.x > 0)
      .sort((a, b) => Math.abs(a.y - ly) - Math.abs(b.y - ly))[0];
    return [sw.x + sw.width / 2, sw.y + sw.height / 2];
  }, name);
}

const code = await open("code");
const tree = (label) => code.locator(".explorer-folders-view .monaco-list-row", { hasText: new RegExp(`^${label.replace(".", "\\.")}$`) }).first();
async function palette(command) {
  await code.keyboard.press("Control+Shift+P"); await sleep(0.4);
  await code.keyboard.type(command, { delay: 45 }); await sleep(0.6);
  await code.keyboard.press("Enter");
}
await code.goto(`${process.env.CODE_URL ?? "http://127.0.0.1:18080"}/?folder=/home/coder/project`);
await code.waitForSelector(".monaco-workbench", { timeout: 60000 });
await tree("src").waitFor({ timeout: 30000 });
await palette("View: Close All Editors"); await sleep(0.5);
await palette("Flag Lens: Clear Identity Simulation"); await sleep(0.5);
await code.locator(".notification-toast .codicon-close").first().click({ timeout: 1500 }).catch(() => {});
// Expand the project tree: src/, src/pages, src/components.
for (const dir of ["src", "components", "pages"]) { await tree(dir).click(); await sleep(0.4); }
await code.mouse.move(1100, 500);
await sleep(1.5);

const lens = (name) => code.locator(".codelens-decoration", { hasText: name }).first();
async function openFile(file) { await clickOn(code, tree(file)); await sleep(0.3); }

const timeline = []; // [{ beat, page, start, end }]
// Show `page`, run `action` alongside the narration, and log the footage span.
async function beat(id, page, action, hold = LEAD + durations[id] + TAIL) {
  const name = Object.keys(pages).find((k) => pages[k] === page);
  await page.bringToFront();
  const start = t(name);
  await Promise.all([action(), sleep(hold)]);
  timeline.push({ beat: id, page: name, start, end: t(name) });
}
const full = (id, min = 0) => Math.max(LEAD + durations[id] + TAIL, min);

// --- the demo ------------------------------------------------------------------------
await card.goto(cardUrl + "?card=title");
await beat("title", card, async () => { await card.evaluate(() => window.play()); }, full("title", 3.2));

await beat("dashboard", dash, async () => {
  await glide(dash, 700, 300);
  for (const n of ["beta_search", "dark_mode", "hero_experiment", "new_checkout"]) {
    await pointAt(dash, dash.getByText(n, { exact: true }).first(), 40); await sleep(0.7);
  }
  await glide(dash, ...(await toggleOf("new_checkout")), 40); // off in Production
});

await beat("project", code, async () => {
  for (const f of ["src", "components", "pages", "package.json"]) { await pointAt(code, tree(f), 30); await sleep(0.45); }
  await openFile("Checkout.jsx");
  await lens("new_checkout").waitFor({ timeout: 15000 });
});

await beat("lenses", code, async () => {
  const b = await lens("new_checkout").boundingBox();
  await glide(code, b.x + 10, b.y + b.height / 2, 30);
  await glide(code, b.x + b.width * 0.65, b.y + b.height / 2, 60);
  await sleep(1.5);
  await glide(code, b.x + b.width - 60, b.y + b.height / 2, 30); // ⚠ Staging ≠ Production
});

// Paced to the line: "So let's ship it… [dialog] confirm first. [click] Confirm, and it's live."
await beat("flip", code, async () => {
  await sleep(0.9);
  await clickOn(code, lens("new_checkout").locator("a").first());
  const item = code.locator(".quick-input-list .monaco-list-row", { hasText: "Production" }).first();
  await item.waitFor(); await sleep(0.6);
  await clickOn(code, item);
  const ok = code.locator(".monaco-dialog-box").getByRole("button", { name: "Confirm" });
  await ok.waitFor(); await sleep(2.2);
  await clickOn(code, ok);
  await code.locator(".codelens-decoration", { hasText: "Production: ON" }).first().waitFor({ timeout: 15000 });
});

await dash.reload();
await dash.getByText("new_checkout").first().waitFor();
await beat("verify", dash, async () => { await glide(dash, 900, 600); await glide(dash, ...(await toggleOf("new_checkout")), 40); });

await beat("experiment", code, async () => {
  await openFile("Home.jsx");
  await lens("hero_experiment").waitFor({ timeout: 15000 });
  const b = await lens("hero_experiment").boundingBox();
  await glide(code, b.x + 10, b.y + b.height / 2); await glide(code, b.x + b.width * 0.7, b.y + b.height / 2, 50);
  await sleep(1.2);
  await pointAt(code, code.locator(".view-line span", { hasText: "hero_experiment" }).last());
  await code.locator(".monaco-hover:not(.hidden)", { hasText: "Environment" }).first().waitFor({ timeout: 6000 }).catch(() => console.warn("experiment hover did not show"));
});
await code.mouse.move(1300, 760); await code.keyboard.press("Escape");

await beat("autocomplete", code, async () => {
  await openFile("PromoBanner.jsx");
  // Caret to the end of the function line, then a fresh indented line.
  await clickOn(code, code.locator(".view-line", { hasText: "export default function PromoBanner" }).first());
  await code.keyboard.press("End"); await code.keyboard.press("Enter");
  await code.keyboard.type('if (flagsmith.hasFeature("', { delay: 60 });
  // Pick from the list (beta_search is first) instead of typing a partial name the lens would flag.
  await code.locator(".suggest-widget.visible").waitFor({ timeout: 6000 }).catch(() => console.warn("suggest did not show"));
  await sleep(3.0);
  await code.keyboard.press("Enter"); await sleep(0.3);
  await code.keyboard.press("End");
  await code.keyboard.type(" return <SearchPromo />;", { delay: 40 });
  await lens("beta_search").waitFor({ timeout: 8000 }).catch(() => console.warn("new lens did not show"));
});

await beat("simulate", code, async () => {
  await openFile("SearchBar.jsx");
  await lens("beta_search").waitFor({ timeout: 15000 });
  await code.keyboard.press("Control+Shift+P"); await sleep(0.3);
  await code.keyboard.type("Flag Lens: Simulate", { delay: 40 }); await sleep(0.4);
  await code.keyboard.press("Enter");
  await code.locator(".quick-input-widget:visible input").first().waitFor(); await sleep(0.3);
  // Inputs are pre-filled with any previous simulation: select all so typing replaces it.
  await code.keyboard.press("Control+A");
  await code.keyboard.type("alice@example.com", { delay: 40 }); await code.keyboard.press("Enter"); await sleep(0.5);
  await code.keyboard.press("Control+A");
  await code.keyboard.type("beta_tester=true", { delay: 45 }); await sleep(0.3); await code.keyboard.press("Enter");
});
// The simulator evaluates Alice in all three environments (4–7 s): cut that wait, like an editor would.
const sim = code.locator(".codelens-decoration", { hasText: "👤 alice@example.com:" }).first();
await sim.waitFor({ timeout: 30000 });
await sleep(0.5);
// The combined lens is wider than the editor, so show the result in the hover's
// "Simulated Identity" table, where Production gets its own row.
await beat("simresult", code, async () => {
  const b = await sim.boundingBox();
  await glide(code, b.x + 40, b.y + b.height / 2, 25);
  await glide(code, b.x + b.width * 0.5, b.y + b.height / 2, 35);
  await pointAt(code, code.locator(".view-line span", { hasText: "beta_search" }).last());
  const hover = code.locator(".monaco-hover:not(.hidden)", { hasText: "Simulated Identity" }).first();
  await hover.waitFor({ timeout: 6000 }).catch(() => console.warn("sim hover did not show"));
  // The hover is height-capped: move into it and scroll so Alice's evaluated rows show.
  const h = await hover.boundingBox();
  if (h) {
    await glide(code, h.x + h.width * 0.35, h.y + h.height * 0.6, 20); await sleep(0.4);
    for (let i = 0; i < 4; i++) { await code.mouse.wheel(0, 80); await sleep(0.15); }
  }
});
await code.mouse.move(1300, 760);

await beat("cleanup", code, async () => {
  await openFile("Header.jsx");
  await lens("dark_mode").waitFor({ timeout: 15000 });
  await clickOn(code, code.locator(".view-line span", { hasText: "hasFeature" }).last());
  await sleep(0.6);
  await code.keyboard.press("Control+.");
  const fix = code.locator(".action-widget .monaco-list-row, .action-widget li", { hasText: "Clean up 'dark_mode'" }).first();
  await fix.waitFor({ timeout: 8000 }); await sleep(1.0);
  await clickOn(code, fix);
  await code.locator(".view-line", { hasText: 'const theme = "dark";' }).first().waitFor({ timeout: 8000 }).catch(() => console.warn("cleanup result not seen"));
  await code.keyboard.press("Control+S"); // saving re-counts stale flags: dark_mode is now unused
});

await beat("sidebar", code, async () => {
  await clickOn(code, code.locator(".activitybar .action-item a[aria-label*='Flag Lens']").first());
  const row = (text) => code.locator(".pane-body .monaco-list-row", { hasText: text }).first();
  await row("Stale Flags").waitFor({ timeout: 15000 });
  await sleep(0.8);
  for (const g of ["Experiments", "Stale Flags"]) { await clickOn(code, row(g)); await sleep(0.9); }
  // Open one flag to show its per-environment states.
  await clickOn(code, code.locator(".pane-body .monaco-list-row", { hasText: /^new_checkout/ }).last());
  await sleep(0.8);
  await glide(code, 200, 250); await glide(code, 200, 700, 70);
});

await card.goto(cardUrl + "?card=end");
await beat("end", card, async () => { await card.evaluate(() => window.play()); }, full("end", 5));

// --- save ------------------------------------------------------------------------------
await palette("Flag Lens: Clear Identity Simulation").catch(() => {});
const files = {};
for (const [name, p] of Object.entries(pages)) { const v = p.video(); await p.close(); files[name] = await v.path(); }
await context.close();
await browser.close();
await setFlag("new_checkout", "Production", false); // leave the demo state as we found it
writeFileSync("out/timeline.json", JSON.stringify({ files, timeline }, null, 2));
console.log(timeline.map((s) => `${s.beat.padEnd(13)} ${s.page.padEnd(5)} ${s.start.toFixed(1)}–${s.end.toFixed(1)}`).join("\n"));
