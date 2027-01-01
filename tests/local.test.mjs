import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { createLocal } from "../web/local.js";

const network = JSON.parse(
  readFileSync(new URL("../web/network.json", import.meta.url), "utf8"),
);
/** Browser storage with an optional size limit. */
class Storage {
  constructor(limit = Infinity) {
    Object.defineProperty(this, "limit", { value: limit });
  }
  getItem(k) {
    return Object.hasOwn(this, k) ? this[k] : null;
  }
  setItem(k, v) {
    const size = Object.keys(this).reduce(
      (n, x) => n + (x === k ? 0 : this[x].length),
      v.length,
    );
    if (size > this.limit) throw Error("QuotaExceededError");
    this[k] = v;
  }
  removeItem(k) {
    delete this[k];
  }
}
const reset = (limit) => {
  for (const name of ["localStorage", "sessionStorage"])
    Object.defineProperty(globalThis, name, {
      value: new Storage(limit),
      configurable: true,
      writable: true,
    });
};
beforeEach(() => reset());

const live = { kind: "key", url: "https://model.test/v1", model: "m", key: "k" };
const answer = (text = "verified result", status = 200) =>
  new Response(
    JSON.stringify({ choices: [{ message: { content: text } }], usage: {} }),
    { status },
  );
async function finished(local, id) {
  for (let i = 0; i < 400; i++) {
    const s = await local.api("runs/" + id);
    if (s.status !== "running") return s;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error("Mission did not finish");
}

test("runs a mission on the chosen model and keeps it after a reload", async () => {
  const seen = [];
  globalThis.fetch = async (url, options) => {
    seen.push([url, options.headers.Authorization]);
    return answer();
  };
  const local = createLocal(network);
  assert.equal((await local.api("config")).demo, true);
  local.connect(live);
  const { id } = await local.api("runs", "POST", { goal: "pilot", mode: "Solo" });
  const s = await finished(local, id);
  assert.equal(s.status, "complete");
  assert.deepEqual(seen, [["https://model.test/v1/chat/completions", "Bearer k"]]);

  const again = createLocal(network);
  assert.equal((await again.api("runs"))[0].goal, "pilot");
  const config = await again.api("config");
  assert.equal(config.demo, false);
  assert.ok(!JSON.stringify(config).includes('"k"'), "the key is not exposed");
  assert.ok(!JSON.stringify(localStorage).includes('"k"'), "nor saved for good");
  const follow = await again.api("runs", "POST", {
    goal: "next",
    mode: "Solo",
    parent: id,
  });
  assert.equal(follow.history.answer, "verified result");
  await finished(again, follow.id);
  await again.api("runs/" + id, "DELETE");
  await assert.rejects(again.api("runs/" + id), { status: 404 });
});

test("stops a mission and closes its open steps", async () => {
  const local = createLocal(network);
  const { id } = await local.api("runs", "POST", {
    goal: "x",
    scenario: "product",
  });
  await assert.rejects(local.api("runs/" + id, "DELETE"), /Stop mission/);
  const s = await local.api(`runs/${id}/stop`, "POST", {});
  assert.equal(s.status, "cancelled");
  assert.deepEqual(s.events.map((e) => e.status), ["cancelled"]);
});

test("a reload marks this tab's unfinished missions as interrupted", async () => {
  const local = createLocal(network);
  const { id } = await local.api("runs", "POST", { goal: "x" });
  const s = await createLocal(network).api("runs/" + id);
  assert.equal(s.status, "interrupted");
  await local.erase();
});

test("switches to max_completion_tokens when a model asks for it", async () => {
  const sent = [];
  globalThis.fetch = async (_, { body }) => {
    body = JSON.parse(body);
    sent.push(body);
    return body.max_tokens
      ? new Response("Use 'max_completion_tokens' instead.", { status: 400 })
      : answer();
  };
  const local = createLocal(network);
  local.connect(live);
  const { id } = await local.api("runs", "POST", { goal: "x", mode: "Solo" });
  assert.equal((await finished(local, id)).status, "complete");
  assert.equal(sent.length, 2);
});

test("reports a rejected key in plain words", async () => {
  globalThis.fetch = async () => answer("", 401);
  const local = createLocal(network);
  await assert.rejects(local.test(live), /rejected the API key/);
});

test("rejects what the server rejects", async () => {
  const local = createLocal(network);
  local.connect(live);
  for (const body of [
    { goal: " " },
    { goal: "x", csv: "a,a\n1,2" },
    { goal: "x", custom: { Odin: "override" } },
    { goal: "x", custom: { constructor: "trick" } },
    { goal: "x", width: 90 },
    { goal: "x", solo: "Missing" },
    { goal: "x", team: ["Nemesis"] },
  ])
    await assert.rejects(local.api("runs", "POST", body), JSON.stringify(body));
  assert.deepEqual(await local.api("runs"), []);
});

test("drops the oldest missions when browser storage is full", async () => {
  reset(9000);
  globalThis.fetch = async () => answer("y".repeat(2500));
  const local = createLocal(network);
  local.connect(live);
  const ids = [];
  for (let i = 0; i < 4; i++) {
    const { id } = await local.api("runs", "POST", { goal: "g" + i, mode: "Solo" });
    await finished(local, id);
    ids.push(id);
  }
  const kept = (await local.api("runs")).map((r) => r.id);
  assert.ok(kept.includes(ids[3]));
  assert.ok(!kept.includes(ids[0]));
});

test("erase removes missions, even ones still running", async () => {
  const local = createLocal(network);
  await local.api("runs", "POST", { goal: "x" });
  await local.erase();
  assert.deepEqual(Object.keys(localStorage), []);
  assert.deepEqual(Object.keys(sessionStorage), []);
});

test("uses Claude when the page offers it", async () => {
  const local = createLocal(network);
  local.offerClaude(async (prompt) => ({
    text: prompt.includes("You are Odin") ? "from Claude" : "?",
  }));
  const config = await local.api("config");
  assert.equal(config.agents[0].model, "Claude");
  const { id } = await local.api("runs", "POST", { goal: "x", mode: "Solo" });
  assert.equal((await finished(local, id)).answer, "from Claude");
});
