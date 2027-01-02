// A static host, a fake model provider and a browser for ui.test.mjs.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";

const WEB = fileURLToPath(new URL("../web/", import.meta.url));
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
};
export const MODEL = "https://model.test/v1";

/** A file from web/, the way a static host would serve it. */
async function file(path) {
  const name = normalize(path === "/" ? "/index.html" : path);
  try {
    return { type: TYPES[extname(name)], body: await readFile(join(WEB, name)) };
  } catch {
    return null;
  }
}

export async function host() {
  const server = createServer(async (req, res) => {
    const found = await file(new URL(req.url, "http://x").pathname);
    res.writeHead(found ? 200 : 404, { "Content-Type": found?.type || "text/plain" });
    res.end(found?.body);
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() };
}

export const launch = () =>
  playwright[process.env.ODIN_BROWSER || "chromium"].launch({
    executablePath: process.env.ODIN_BROWSER_PATH || undefined,
  });

/** What a model called `model` says. Its name picks how it behaves. */
function speak({ model, messages }) {
  const user = messages[1].content,
    agent = messages[0].content.match(/You are (\w+)\./)?.[1] || "Test";
  let content = `${agent} says this is fine.`,
    finish_reason = "stop";
  if (user.includes("Respond with a JSON object mapping")) {
    const names = Object.keys(JSON.parse(user.match(/specialists\. (\{.*\}) Respond/s)[1]));
    content = JSON.stringify(Object.fromEntries(names.slice(0, 4).map((a) => [a, "Work"])));
  } else if (user.includes("triangular simulation"))
    content = '{"low":20,"likely":60,"high":100,"threshold":50}';
  else if (model === "cut" && user.includes("Deliver the requested")) {
    content = "## Plan\n\nStep two is to";
    finish_reason = "length";
  }
  return {
    choices: [{ message: { content }, finish_reason }],
    usage: { total_tokens: 100 },
  };
}

/** A page with a fake provider behind it. `log` holds every model request. */
export async function open(browser, options = {}) {
  const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      ...options,
    }),
    log = [],
    errors = [];
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, content-type",
  };
  await context.route(MODEL + "/**", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (request.url().endsWith("/models"))
      return route.fulfill({ headers, json: { data: [{ id: "plain" }, { id: "cut" }] } });
    const body = request.postDataJSON();
    log.push(body);
    if (body.model === "slow") await new Promise((r) => setTimeout(r, 350));
    await route.fulfill({ headers, json: speak(body) }).catch(() => {});
  });
  // The same files at an address other people's sites could share.
  await context.route("https://someone.github.io/**", async (route) => {
    const found = await file(new URL(route.request().url()).pathname);
    return found
      ? route.fulfill({ contentType: found.type, body: found.body })
      : route.fulfill({ status: 404 });
  });
  context.on("page", (page) => {
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  });
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  return { context, page, log, errors };
}

/** Wait until the mission on screen ends, and return its status. */
export async function ended(page) {
  await page.waitForFunction(
    () =>
      !["working", "Standby", "Reconnecting"].includes(
        document.getElementById("status").textContent,
      ),
    null,
    { timeout: 20000 },
  );
  return page.textContent("#status");
}

export async function connect(page, model = "plain") {
  await page.click("#connection");
  await page.check("[name=kind][value=key]");
  await page.selectOption("#provider", "Other");
  await page.fill("#url", MODEL);
  await page.fill("#secret", "sk-secret-for-tests");
  await page.fill("#model", model);
  await page.click("#go");
  await page.waitForFunction(() => !document.getElementById("dialog").open);
}

export async function mission(page, goal, mode = "Swarm") {
  await page.selectOption("#mode", mode);
  await page.fill("#goal", goal);
  await page.click("#launch");
  const status = await ended(page);
  await page.waitForSelector("#actions button:has-text('Delete')");
  return status;
}

export async function buildAgent(page, name, role) {
  await page.click("#agents");
  await page.click("#create");
  await page.fill("#name", name);
  await page.fill("#role", role);
  await page.click("#add .primary");
}
