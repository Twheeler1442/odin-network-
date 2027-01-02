// The journeys people take, in a real browser. ODIN_BROWSER picks chromium, firefox
// or webkit. Needs `npm ci` and `npx playwright install`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  MODEL,
  buildAgent,
  connect,
  ended,
  host,
  launch,
  mission,
  open,
} from "./browser.mjs";

const axe = await readFile(
  new URL("../node_modules/axe-core/axe.min.js", import.meta.url),
  "utf8",
);
let browser, site;
before(async () => {
  [browser, site] = await Promise.all([launch(), host()]);
});
after(async () => {
  await browser?.close();
  site?.close();
});

/** Run a test in a fresh browser profile, and fail on any script error. */
const journey = (name, fn, options) =>
  test(name, async () => {
    const tools = await open(browser, options);
    try {
      await tools.page.goto(options?.url || site.url);
      await tools.page.waitForSelector(".node");
      await fn(tools);
      assert.deepEqual(tools.errors, []);
    } finally {
      await tools.context.close();
    }
  });
const agents = (page) =>
  page.evaluate(() => JSON.parse(localStorage["odin.agents"] || "{}"));
const click = (page, label) =>
  page.click(`#actions button:text-is("${label}")`);

journey("the demo runs and its figures lead to the step behind them", async ({ page }) => {
  await page.click("#launch");
  assert.equal(await ended(page), "done");
  await page.waitForSelector("#report.current");
  assert.match(await page.textContent("#feed"), /72\.2% of trials/);
  await page.click("[data-step]");
  assert.match(await page.textContent(".step[open] summary"), /Omnis.*Simulation/);
  await click(page, "Retry");
  await page.click("#actions button:text-is('Stop mission')");
  assert.equal(await ended(page), "stopped");
});

journey("connects a model, lists its models and runs a goal", async ({ page, log }) => {
  await page.click("#connection");
  await page.selectOption("#provider", "Other");
  await page.fill("#url", MODEL);
  await page.click("#list");
  await page.waitForSelector("#models option[value=cut]", { state: "attached" });
  await page.click("#close");
  await connect(page);
  assert.match(await page.textContent("#cost"), /about 8 model calls/);
  assert.equal(await mission(page, "Plan it"), "done");
  assert.ok(log.length <= 9, `${log.length} calls`);
  await click(page, "Follow up");
  await mission(page, "And then?", "Solo");
  assert.match(log.at(-1).messages[1].content, /Plan it/);
});

journey("a cut report says so", async ({ page }) => {
  await connect(page, "cut");
  assert.equal(await mission(page, "Plan it"), "partial");
  await page.click("#report");
  assert.match(await page.textContent("#alerts"), /cut short by the reply limit/);
});

journey("your agents survive older missions", async ({ page }) => {
  const remove = async (name) => {
    await page.click("#agents");
    await page.click(`[data-agent=${name}]`);
    await page.click("#retire");
    await page.click("#retire");
  };
  await connect(page);
  await buildAgent(page, "Scout", "VERSION ONE");
  await page.click("#direct");
  await mission(page, "Scout it", "Solo");
  await page.click("#agents");
  await page.click("[data-agent=Scout]");
  await page.click("#revise");
  await page.fill("#role", "VERSION TWO");
  await page.click("#add .primary");
  assert.equal(await page.textContent("#brief"), "VERSION TWO");
  assert.match(await page.textContent("#panel details"), /earlier version.*VERSION ONE/);
  await page.click("#close");
  await click(page, "Reuse goal");
  assert.deepEqual(await agents(page), { Scout: "VERSION TWO" });
  // A removed agent comes back only for a mission that used it.
  await remove("Scout");
  await page.click("#agents");
  assert.match(await page.textContent("[data-agent=Scout]"), /From this mission/);
  await page.click("#close");
  await click(page, "Reuse goal");
  assert.deepEqual(await agents(page), { Scout: "VERSION ONE" });
  await page.click("#fresh");
  await mission(page, "Odin picks");
  await remove("Scout");
  await click(page, "Reuse goal");
  assert.deepEqual(await agents(page), {});
});

journey("nothing can save a ninth agent", async ({ page, log }) => {
  await connect(page);
  await buildAgent(page, "Extra", "From an old mission");
  await page.click("#direct");
  await mission(page, "Alone", "Solo");
  await page.evaluate(() => {
    const eight = Object.fromEntries([..."ABCDEFGH"].map((c) => [c + c, "Do one thing"]));
    localStorage["odin.agents"] = JSON.stringify(eight);
  });
  await page.reload();
  await page.waitForSelector("#actions button:text-is('Reuse goal')");
  await click(page, "Reuse goal");
  assert.match(await page.textContent("#toast"), /Extra did not fit/);
  assert.equal(Object.keys(await agents(page)).length, 8);
  await page.click("#fresh");
  log.length = 0;
  assert.equal(await mission(page, "Still works"), "done");
});

journey("standing instructions reach every agent as instructions", async ({ page, log }) => {
  await connect(page);
  await page.click("#settings");
  await page.fill("#standing", "Answer in French");
  await page.click("#limits .primary");
  log.length = 0;
  await mission(page, "Plan it");
  assert.ok(log.every((r) => r.messages[0].content.includes("Answer in French")));
});

journey("retry keeps the CSV, reuse says it is gone", async ({ page }) => {
  await connect(page);
  // Saved by Excel in Germany: semicolons, decimal commas, Windows-1252.
  await page.setInputFiles("#file", {
    name: "umsatz.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Stra\xdfe;Umsatz\nA;1,50\nB;2,50\n", "latin1"),
  });
  await mission(page, "Profile it");
  await page.click("#feed > details summary");
  assert.match(await page.textContent("#feed > details"), /Straße/);
  await click(page, "Reuse goal");
  assert.match(await page.textContent("#toast"), /CSV is not attached/);
  await click(page, "Retry");
  await ended(page);
  await page.waitForSelector("#feed > details");
  assert.match(await page.textContent("#feed > details"), /2 rows/);
});

journey("a draft survives a reload and New mission can be undone", async ({ page }) => {
  await connect(page);
  await page.fill("#goal", "A long goal");
  await page.reload();
  await page.waitForFunction(() => document.getElementById("goal").value);
  assert.equal(await page.inputValue("#goal"), "A long goal");
  await page.click("#fresh");
  assert.equal(await page.inputValue("#goal"), "");
  await page.click("#toast button");
  assert.equal(await page.inputValue("#goal"), "A long goal");
});

journey("keyboard focus and open steps survive a mission", async ({ page }) => {
  await connect(page, "slow");
  await page.fill("#goal", "Focus");
  await page.click("#launch");
  await page.waitForSelector(".step");
  await page.focus(".node[data-name=Apollo]");
  await page.waitForTimeout(900);
  assert.equal(
    await page.evaluate(() => document.activeElement.dataset.name),
    "Apollo",
  );
  await page.focus(".step summary");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(900);
  assert.deepEqual(
    await page.evaluate(() => [
      document.activeElement.tagName,
      document.querySelector(".step").open,
    ]),
    ["SUMMARY", true],
  );
  assert.match(await page.textContent("#announce"), /\w/);
  await ended(page);
});

journey("a duplicated tab shows the mission as running", async ({ page, context }) => {
  await connect(page, "slow");
  await page.fill("#goal", "Two tabs");
  await page.click("#launch");
  await page.waitForTimeout(2500);
  const [copy] = await Promise.all([
    context.waitForEvent("page"),
    page.evaluate(() => void window.open(location.href)),
  ]);
  await copy.waitForSelector(".step");
  assert.match(await copy.textContent("#status"), /working|done/);
  await ended(page);
  assert.equal(await ended(copy), "done");
});

journey("backs up, erases and restores", async ({ page }) => {
  await connect(page);
  await buildAgent(page, "Scout", "Keep me");
  await page.click("#close");
  await mission(page, "Keep this");
  await page.click("#settings");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#save"),
  ]);
  const saved = JSON.parse(await readFile(await download.path(), "utf8"));
  // A hand-edited file must not bring in an agent that no mission would accept.
  saved.agents.Novel = "x".repeat(601);
  const backup = Buffer.from(JSON.stringify(saved));
  await page.click("#erase");
  await Promise.all([page.waitForNavigation(), page.click("#erase")]);
  await page.waitForSelector(".node");
  assert.deepEqual(
    await page.evaluate(() => Object.keys(localStorage)),
    [],
  );
  await page.click("#settings");
  await page.setInputFiles("#backup", {
    name: "b.json",
    mimeType: "application/json",
    buffer: backup,
  });
  await page.waitForSelector("#notice:has-text('Restored 1 missions and 1 agents')");
  await page.click("#close");
  await page.click("#history");
  assert.match(await page.textContent("#past"), /Keep this/);
});

journey(
  "a shared address never stores the key",
  async ({ page }) => {
    await connect(page);
    const stored = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
    );
    assert.ok(!stored.includes("sk-secret"), stored);
    await page.reload();
    await page.waitForSelector("#connection:has-text('Reconnect')");
    await page.click("#connection");
    assert.equal(await page.inputValue("#model"), "plain");
  },
  { url: "https://someone.github.io/" },
);

for (const [width, height] of [
  [320, 568],
  [390, 844],
  [844, 390],
])
  journey(
    `fits a ${width} by ${height} screen with room for fingers`,
    async ({ page }) => {
      await connect(page);
      const { overflow, small } = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        small: [...document.querySelectorAll("button, select")]
          .filter((e) => e.offsetParent)
          .map((e) => [e.id || e.textContent.trim(), e.getBoundingClientRect()])
          .filter(([, r]) => Math.min(r.width, r.height) < 43.5)
          .map(([name, r]) => `${name} ${r.width}x${r.height}`),
      }));
      assert.ok(overflow <= 0, `${overflow}px too wide`);
      assert.deepEqual(small, []);
      assert.ok(await page.isVisible("#team span"), "team button has words");
    },
    { viewport: { width, height }, hasTouch: true },
  );

journey("passes automated accessibility checks", async ({ page }) => {
  await page.click("#launch");
  await ended(page);
  const check = async (where) => {
    await page.evaluate(axe);
    const { violations } = await page.evaluate(() => axe.run());
    assert.deepEqual(
      violations.map((v) => `${where}: ${v.id} ${v.nodes[0].target}`),
      [],
    );
  };
  for (const tab of ["report", "activity", "stats"]) {
    await page.click("#" + tab);
    await check(tab);
  }
  for (const dialog of ["agents", "settings", "guide", "history", "connection"]) {
    await page.click("#" + dialog);
    await page.waitForTimeout(50);
    await check(dialog);
    await page.click("#close");
  }
});

test("the server edition explains a wrong token and keeps agents on sign-out", async () => {
  const free = createServer();
  await new Promise((r) => free.listen(0, "127.0.0.1", r));
  const { port } = free.address();
  await new Promise((r) => free.close(r));
  const data = await mkdtemp(join(tmpdir(), "odin-")),
    url = `http://127.0.0.1:${port}/`,
    token = "a-token-only-used-by-these-tests";
  const server = spawn(
    process.env.ODIN_PYTHON || "python",
    ["-m", "uvicorn", "app:app", "--port", String(port), "--log-level", "warning"],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, ODIN_TOKEN: token, ODIN_DATA: data, ODIN_MODEL: "" },
      stdio: "ignore",
    },
  );
  const { context, page } = await open(browser);
  try {
    for (let i = 0; i < 100; i++) {
      if (await fetch(url + "health").then((r) => r.ok, () => false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await page.goto(url);
    await page.fill("#token", "wrong");
    await page.click("#auth button");
    await page.waitForSelector("#notice:has-text('not accepted')");
    await page.fill("#token", token);
    await page.click("#auth button");
    await page.waitForSelector(".node");
    await buildAgent(page, "Scout", "Keep me");
    await page.click("#close");
    await page.click("#launch");
    assert.equal(await ended(page), "done");
    await page.click("#history");
    await page.fill("#find", "nothing like this");
    await page.waitForSelector("#past:has-text('No goal matches')");
    await page.fill("#find", "pilot");
    await page.waitForSelector("[data-run]");
    await page.click("#close");
    await page.click("#settings");
    await Promise.all([page.waitForNavigation(), page.click("#leave")]);
    await page.waitForSelector("#auth");
    assert.ok(await page.isHidden("#notice"), "a first visit is not an error");
    assert.deepEqual(await agents(page), { Scout: "Keep me" });
  } finally {
    await context.close();
    server.kill();
    await rm(data, { recursive: true, force: true }).catch(() => {});
  }
});
