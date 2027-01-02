// Mission engine for the browser edition. A port of engine.py. Prompts, limits and
// messages live in network.json, which both read. tests/test_parity.py fails if the
// two engines drift apart.

export const LIMIT = 24;
export const ATTEMPTS = 3;
export const MAX_TOKENS = 1600;
const RESERVE = 2; // calls kept back for the final report
const PATIENCE = 90; // seconds to wait for one reply
const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504, 529]);

/** A failure whose message is safe and useful to show in the workspace. */
export class MissionError extends Error {}

// ---------------------------------------------------------------- statistics

/** Python's Mersenne Twister, so a seed gives the same trials in both editions. */
class Random {
  constructor(seed) {
    const s = (this.s = new Uint32Array(624));
    s[0] = 19650218;
    for (let i = 1; i < 624; i++)
      s[i] = Math.imul(1812433253, s[i - 1] ^ (s[i - 1] >>> 30)) + i;
    const mix = (i) => s[i - 1] ^ (s[i - 1] >>> 30);
    let i = 1;
    for (let k = 0; k < 624; k++) {
      s[i] = (s[i] ^ Math.imul(mix(i), 1664525)) + seed;
      if (++i > 623) [s[0], i] = [s[623], 1];
    }
    for (let k = 0; k < 623; k++) {
      s[i] = (s[i] ^ Math.imul(mix(i), 1566083941)) - i;
      if (++i > 623) [s[0], i] = [s[623], 1];
    }
    s[0] = 0x80000000;
    this.i = 624;
  }
  int() {
    const s = this.s;
    if (this.i > 623) {
      for (let k = 0; k < 624; k++) {
        const y = (s[k] & 0x80000000) | (s[(k + 1) % 624] & 0x7fffffff);
        s[k] = s[(k + 397) % 624] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      this.i = 0;
    }
    let y = s[this.i++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    return (y ^ (y >>> 18)) >>> 0;
  }
  next() {
    const a = this.int() >>> 5,
      b = this.int() >>> 6;
    return (a * 67108864 + b) / 9007199254740992;
  }
  triangular(low, high, mode) {
    let u = this.next(),
      c = (mode - low) / (high - low);
    if (u > c) [u, c, low, high] = [1 - u, 1 - c, high, low];
    return low + (high - low) * Math.sqrt(u * c);
  }
}

export function simulate(low, likely, high, threshold) {
  if (
    [low, likely, high, threshold].some(
      (v) => typeof v !== "number" || !(v >= -1e12 && v <= 1e12),
    ) ||
    !(low <= likely && likely <= high) ||
    low === high
  )
    throw new RangeError(
      "Expected bounded low <= likely <= high with a positive range.",
    );
  const rng = new Random(42);
  const vals = Float64Array.from({ length: 10000 }, () =>
    rng.triangular(low, high, likely),
  ).sort();
  const bins = Array(24).fill(0);
  for (const v of vals)
    bins[Math.min(23, Math.trunc(((v - low) / (high - low)) * 24))]++;
  return {
    trials: vals.length,
    distribution: "triangular",
    seed: 42,
    low,
    likely,
    high,
    threshold,
    p05: vals[500],
    median: vals[5000],
    p95: vals[9500],
    probability_at_least_threshold:
      vals.filter((v) => v >= threshold).length / vals.length,
    bins,
  };
}

/** Compensated sum, so long columns do not lose precision. */
function sum(values) {
  let total = 0,
    lost = 0;
  for (const x of values) {
    const t = total + x;
    lost += Math.abs(total) >= Math.abs(x) ? total - t + x : x - t + total;
    total = t;
  }
  return total + lost;
}

/** The separator used most in the first line, outside quotes. Commas win ties. */
function delimiter(raw) {
  const counts = { ",": 0, ";": 0, "\t": 0, "|": 0 };
  let quoted = false;
  for (const c of raw) {
    if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === "\r" || c === "\n") break;
    else if (c in counts) counts[c]++;
  }
  return Object.keys(counts).reduce((a, b) => (counts[b] > counts[a] ? b : a));
}

/** Strict CSV reader: quoted fields, doubled quotes, LF or CRLF, blank lines skipped. */
function parseCsv(raw, separator) {
  const rows = [],
    ends = (c) => c === separator || c === "\r" || c === "\n";
  let row = [],
    i = 0;
  while (i < raw.length) {
    let value = "",
      quoted = raw[i] === '"';
    if (quoted) {
      for (i++; ; i++) {
        if (i >= raw.length) throw new RangeError("Check the quotes in the file.");
        if (raw[i] !== '"') value += raw[i];
        else if (raw[i + 1] === '"') value += raw[i++];
        else break;
      }
      if (++i < raw.length && !ends(raw[i]))
        throw new RangeError("Check the quotes in the file.");
    } else {
      const from = i;
      while (i < raw.length && !ends(raw[i])) i++;
      value = raw.slice(from, i);
    }
    const blank = !row.length && !value && !quoted && raw[i] !== separator;
    if (!blank) row.push(value);
    if (raw[i] === separator) {
      if (++i >= raw.length || "\r\n".includes(raw[i])) row.push("");
      else continue;
    }
    if (raw[i] === "\r" && raw[i + 1] === "\n") i++;
    i++;
    if (row.length) rows.push(row);
    row = [];
  }
  if (row.length) rows.push(row);
  return rows;
}

const US_NUMBER =
  "[0-9]{1,3}(?:,[0-9]{3})+(?:\\.[0-9]+)?|(?:[0-9]+\\.?[0-9]*|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?";
const EU_NUMBER = "[0-9]{1,3}(?:\\.[0-9]{3})+(?:,[0-9]+)?|[0-9]+(?:,[0-9]+)?";
const cell = (n) => RegExp(`^([+-]?)([$€£¥]?) ?([+-]?)(${n}) ?([%$€£¥]?)$`);
const US_CELL = cell(US_NUMBER),
  EU_CELL = cell(EU_NUMBER);
const DECIMAL_COMMA = /^[^0-9]*[0-9]+(?:\.[0-9]{3})*,[0-9]+[^0-9]*$/;
// Columns that only look like numbers. Averaging an order ID means nothing.
const LABEL =
  /(?:^|[^a-z])(?:id|zip|zip ?code|postal ?code|postcode|phone|sku|code)s?$/i;
const CAMEL_LABEL = /[a-z](?:Id|ID|Zip|Sku|SKU|Phone|Code)$/;

/** Read 1290, $1,290.50, (12), 45% or 1.290,50 as [number, unit], else null. */
export function measure(text, european) {
  const negative = text.startsWith("(") && text.endsWith(")");
  const match = (negative ? text.slice(1, -1) : text).match(
    european ? EU_CELL : US_CELL,
  );
  if (!match) return null;
  let [, before, symbol, after, digits, unit] = match;
  if ((before && after) || (symbol && unit) || (negative && (before || after)))
    return null;
  if (european) digits = digits.replaceAll(".", "").replace(",", ".");
  const value = Number(digits.replaceAll(",", ""));
  if (!(value <= 1e100)) return null;
  return [negative || before === "-" || after === "-" ? -value : value, symbol || unit];
}

/** Summarize a CSV by column. Agents see this summary and never the rows. */
export function profile(raw) {
  const separator = delimiter(raw);
  const [first = [], ...rows] = parseCsv(raw, separator),
    headers = first.map((h) => h.trim());
  if (
    headers.length < 1 ||
    headers.length > 40 ||
    new Set(headers).size !== headers.length ||
    headers.some((h) => !h || h.length > 80)
  )
    throw new RangeError("Use 1 to 40 different, named columns.");
  if (rows.length > 20000 || rows.some((r) => r.length !== headers.length))
    throw new RangeError(
      "Every row needs the same number of values, up to 20,000 rows.",
    );
  if (!rows.length) throw new RangeError("The file has no rows under its header.");
  const european =
    separator === ";" && rows.some((r) => r.some((v) => DECIMAL_COMMA.test(v.trim())));
  const columns = {};
  headers.forEach((h, k) => {
    const present = rows.map((r) => r[k].trim()).filter(Boolean);
    const item = (columns[h] = {
      missing: rows.length - present.length,
      distinct: new Set(present).size,
    });
    const label =
      LABEL.test(h) || CAMEL_LABEL.test(h) || present.some((v) => /^0[0-9]+$/.test(v));
    const cells = label ? [] : present.map((v) => measure(v, european));
    if (!cells.length || cells.includes(null)) {
      const counts = new Map();
      for (const v of present) counts.set(v, (counts.get(v) || 0) + 1);
      item.top = [...counts]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([v, c]) => [head(v, 60), c]);
      return;
    }
    const nums = cells.map(([n]) => n),
      units = new Set(cells.map(([, u]) => u));
    if (units.size === 1 && !units.has("")) item.unit = [...units][0];
    const sorted = Float64Array.from(nums).sort(),
      n = nums.length,
      total = sum(nums),
      mean = total / n;
    Object.assign(item, {
      mean,
      median: (sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2,
      min: sorted[0],
      max: sorted[n - 1],
      total,
      stdev: n > 1 ? Math.sqrt(sum(nums.map((x) => (x - mean) ** 2)) / (n - 1)) : 0,
    });
  });
  return { rows: rows.length, columns };
}

// ---------------------------------------------------------------------- text

const commas = (text) => text.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Short, readable number: 60, 33.21, 1,290. */
export function number(x) {
  const [whole, part] = x
    .toFixed(Number.isInteger(x) || Math.abs(x) >= 1000 ? 0 : 2)
    .split(".");
  return commas(whole) + (part ? "." + part : "");
}
export const percent = (x) => (x * 100).toFixed(1) + "%";

export const describe = (s) =>
  `${number(s.trials)} triangular trials (low ${number(s.low)}, likely ` +
  `${number(s.likely)}, high ${number(s.high)}, seed ${s.seed}). ` +
  `Median ${number(s.median)}. 90% of trials fell between ${number(s.p05)} ` +
  `and ${number(s.p95)}. ${percent(s.probability_at_least_threshold)} reached ` +
  `at least ${number(s.threshold)}.`;

/**
 * The code behind each tool name in network.json. The model only suggests inputs.
 * `run` is ordinary code: it throws if they make no sense, and returns an object that
 * can be saved as JSON. Keep this in step with CALCULATIONS in engine.py.
 */
export const CALCULATIONS = {
  Simulation: { run: simulate, describe },
};

/** Put values into a prompt in one pass, so braces inside a value stay as written. */
const fill = (template, values) =>
  template.replace(/\{(\w+)\}/g, (all, k) =>
    Object.hasOwn(values, k) ? values[k] : all,
  );

/** The first `size` characters, counted as Python counts them. */
function head(text, size) {
  if (text.length <= size) return text;
  const letters = [...text];
  return letters.length <= size ? text : letters.slice(0, size).join("");
}

/** Shorten text and say so, so a reader does not blame the writer for the gap. */
export function clip(text, size, mark) {
  const short = head(text, size);
  return short === text ? text : short + mark;
}

/** End of the balanced {...} that starts at `from`, or -1. */
function closing(text, from) {
  let depth = 0,
    quoted = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{") depth++;
    else if (c === "}" && !--depth) return i + 1;
  }
  return -1;
}

/** Return the first JSON object in a reply, even inside a fence or prose. */
export function parseObject(text) {
  for (let i = text.indexOf("{"); i >= 0; i = text.indexOf("{", i + 1)) {
    const end = closing(text, i);
    if (end < 0) continue;
    try {
      return JSON.parse(text.slice(i, end));
    } catch {
      // Not JSON from here. Try the next brace.
    }
  }
  return null;
}

// ----------------------------------------------------------------- providers

export const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });

/** Runs at most `size` tasks at once. */
export class Slots {
  constructor(size) {
    this.free = size;
    this.queue = [];
  }
  async run(task) {
    if (this.free > 0) this.free--;
    else await new Promise((next) => this.queue.push(next));
    try {
      return await task();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.free++;
    }
  }
}

function explain(status) {
  if (status === 401 || status === 403)
    return `Provider rejected the API key (HTTP ${status})`;
  if (status === 404) return "Model or endpoint not found (HTTP 404)";
  if (status === 429)
    return "Provider rate limit or quota reached (HTTP 429)";
  return `Provider HTTP ${status}`;
}

/** Any Chat Completions endpoint, called straight from the browser. */
export class HttpProvider {
  constructor({
    url,
    model,
    key = "",
    maxTokens = MAX_TOKENS,
    backoff = 1000,
    slots = new Slots(4),
  }) {
    Object.assign(this, { model, key, maxTokens, backoff, slots });
    this.url = url.replace(/\/+$/, "");
    this.legacy = true;
  }
  async post(system, user, { signal, spend }, legacy) {
    return this.slots.run(async () => {
      signal?.throwIfAborted();
      spend();
      const timer = new AbortController(),
        stop = () => timer.abort(signal.reason);
      signal?.addEventListener("abort", stop, { once: true });
      const clock = setTimeout(
        () =>
          timer.abort(
            new MissionError(`Provider took longer than ${PATIENCE} seconds`),
          ),
        PATIENCE * 1000,
      );
      try {
        const r = await fetch(this.url + "/chat/completions", {
          method: "POST",
          signal: timer.signal,
          headers: {
            "Content-Type": "application/json",
            ...(this.key && { Authorization: "Bearer " + this.key }),
          },
          body: JSON.stringify({
            model: this.model,
            // Hidden reasoning counts toward max_completion_tokens, so leave room.
            ...(legacy
              ? { max_tokens: this.maxTokens }
              : { max_completion_tokens: this.maxTokens * 4 }),
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
          }),
        });
        return { status: r.status, headers: r.headers, text: await r.text() };
      } finally {
        clearTimeout(clock);
        signal?.removeEventListener("abort", stop);
      }
    });
  }
  async send(system, user, options) {
    for (let failures = 0; ; ) {
      // A little randomness keeps parallel agents from retrying in step.
      let wait = this.backoff * 3 ** failures * (1 + Math.random() / 2),
        r;
      const legacy = this.legacy;
      try {
        r = await this.post(system, user, options, legacy);
      } catch (error) {
        // fetch reports every network and CORS failure as a TypeError.
        if (!(error instanceof TypeError)) throw error;
        if (++failures >= ATTEMPTS)
          throw new MissionError(
            "Could not reach the provider. Check the address and that it accepts requests from a browser",
          );
        await sleep(wait, options.signal);
        continue;
      }
      if (legacy && r.status === 400 && r.text.includes("max_completion_tokens")) {
        this.legacy = false;
        continue;
      }
      if (RETRY_STATUS.has(r.status) && failures < ATTEMPTS - 1) {
        failures++;
        const after = Number(r.headers.get("retry-after"));
        if (after > 0) wait = Math.max(wait, Math.min(20, after) * 1000);
        await sleep(wait, options.signal);
        continue;
      }
      if (r.status >= 400) throw new MissionError(explain(r.status));
      let text, tokens, cut;
      try {
        const result = JSON.parse(r.text),
          choice = result.choices[0];
        text = (choice.message.content || "").trim();
        tokens = Math.trunc(result.usage?.total_tokens || 0);
        cut = choice.finish_reason === "length";
      } catch {
        throw new MissionError("Provider sent a reply in an unexpected format");
      }
      if (!text)
        throw new MissionError(
          cut
            ? "The reply hit the token limit before any text. Raise the reply length"
            : "The model sent an empty reply",
        );
      const short = head(text, 12000);
      return { text: short, tokens, truncated: cut || short !== text };
    }
  }
}

// ------------------------------------------------------------------- mission

/** Close steps that were still running when a mission ended early. */
export function settle(state, status) {
  for (const event of state.events)
    if (event.status === "running") event.status = status;
}

/** Keep finished reports when a mission ends before Odin can write his. */
export function salvage(state, texts) {
  if (state.answer || state.mode === "Solo") return;
  const reports = new Map();
  for (const e of state.events)
    if (e.stage === "Analysis" && e.status === "complete" && e.text)
      reports.set(e.agent, e.text);
  if (reports.size)
    state.answer = [
      texts.salvaged,
      ...[...reports].map(([a, r]) => `## ${a}\n\n${r}`),
    ].join("\n\n");
}

export class Mission {
  /**
   * provider: an object with `model` and `send(system, user, {signal, spend})`,
   * or null to replay the scripted mission.
   */
  constructor(state, { network, provider, save = () => {}, signal, pace = 1 }) {
    Object.assign(this, { s: state, network, provider, save, signal, pace });
    this.roles = Object.fromEntries(network.agents.map((a) => [a.name, a.role]));
    Object.assign(this.roles, state.custom);
    this.scene =
      network.scenarios.find((s) => s.id === state.scenario) ||
      network.scenarios[0];
    this.context = JSON.stringify({
      goal: state.goal,
      history: state.history || {},
      profile: state.profile ?? null,
      attachment: state.notes || "",
    });
    this.results = {};
    this.computed = state.computed = {};
    this.reason = "";
  }
  fill(name, values = {}) {
    return fill(this.network.prompts[name], values);
  }
  event(agent, stage, text = "", status = "complete", extra = {}) {
    const entry = { agent, stage, text, status, at: Date.now() / 1000, ...extra };
    this.s.events.push(entry);
    this.save(this.s);
    return entry;
  }
  system(agent) {
    const { instructions } = this.s;
    return (
      this.fill("system", { agent, role: this.roles[agent] }) +
      (instructions ? this.fill("standing", { instructions }) : "")
    );
  }
  async request(agent, instruction, cap) {
    const reply = await this.provider.send(
      this.system(agent),
      this.context + "\n" + instruction,
      {
        signal: this.signal,
        spend: () => {
          if (this.s.calls >= cap) throw new MissionError("Call limit reached");
          this.s.calls++;
          this.save(this.s);
        },
      },
    );
    this.s.tokens += reply.tokens;
    return reply;
  }
  async ask(agent, stage, task, sample) {
    const start = performance.now(),
      entry = this.event(agent, stage, "", "running");
    let answer = "";
    try {
      let extra = {};
      if (this.provider) {
        // Keep the last calls for the report, so the cap cannot cost the result.
        const spare = stage === "Delivery" ? 0 : RESERVE;
        const reply = await this.request(agent, task, LIMIT - spare);
        answer = reply.text;
        extra = { tokens: reply.tokens, ...(reply.truncated && { truncated: true }) };
      } else {
        await sleep((700 + agent.length * 80) * this.pace, this.signal);
        answer = sample;
      }
      Object.assign(entry, {
        text: answer,
        status: "complete",
        model: this.provider ? this.provider.model : "Sample",
        ...extra,
      });
    } catch (error) {
      this.signal?.throwIfAborted();
      const expected = error instanceof MissionError;
      if (!expected) console.error(agent, stage, error);
      this.reason = expected
        ? error.message
        : "Unexpected error. The browser console has the details";
      Object.assign(entry, { text: this.reason, status: "failed" });
    }
    entry.seconds = Math.round((performance.now() - start) / 10) / 100;
    this.save(this.s);
    return answer;
  }
  sample(agent) {
    if (agent === "Odin") return this.scene.delivery;
    if (agent === "Nemesis") return this.scene.challenge;
    return this.scene.reports[agent] || this.network.texts.no_script;
  }
  /** Run the agent's tool, if it has one. Returns what to add to its prompt. */
  async calculate(agent) {
    const { tools, texts } = this.network,
      tool = Object.hasOwn(tools, agent) && tools[agent];
    if (!tool) return "";
    const raw = await this.ask(
      agent,
      "Tool selection",
      tool.request,
      JSON.stringify(this.scene.tools?.[agent] ?? null),
    );
    const args = parseObject(raw);
    if (!args || !Object.keys(args).length) return "";
    let data, result;
    try {
      if (tool.inputs.some((k) => !(k in args))) throw new RangeError();
      const { run, describe } = CALCULATIONS[tool.name];
      data = run(...tool.inputs.map((k) => args[k]));
      result = describe(data);
    } catch {
      this.event(agent, "Tool skipped", texts.tool_skipped);
      return "";
    }
    this.results[tool.name] = data;
    this.computed[tool.name] = result;
    this.event(agent, tool.name, result, "complete", { data });
    return this.fill("tool_result", { tool: tool.name, result });
  }
  async worker(agent, assignment) {
    assignment += await this.calculate(agent);
    return this.ask(
      agent,
      "Analysis",
      this.fill("analysis", { assignment }),
      this.sample(agent),
    );
  }
  /** Choose specialists and give each one an assignment. */
  async dispatch() {
    const { team, width, history } = this.s,
      { texts } = this.network;
    // Echo compares with an earlier mission, so it sits out when there is none.
    const idle = ["Odin", "Nemesis"];
    if (!Object.keys(history || {}).length) idle.push("Echo");
    // A hand-picked team keeps its members. Odin only writes assignments.
    const pool = team.length
      ? team
      : Object.keys(this.roles).filter((a) => !idle.includes(a));
    const request = team.length
      ? this.fill("assign_team")
      : this.fill("assign_auto", { width });
    const roles = (names, source = {}) =>
      Object.fromEntries(names.map((a) => [a, source[a] || this.roles[a]]));
    const plan = await this.ask(
      "Odin",
      "Dispatch",
      this.fill("assign", { request, roles: JSON.stringify(roles(pool)) }),
      JSON.stringify(
        team.length ? roles(team, this.scene.dispatch) : this.scene.dispatch,
      ),
    );
    const tasks = Object.entries(parseObject(plan) || {})
      .filter(([a, v]) => pool.includes(a) && typeof v === "string" && v.trim())
      .map(([a, v]) => [a, head(v, 800)]);
    if (team.length) {
      if (!tasks.length) this.event("Odin", "Fallback", texts.fallback_team);
      return roles(team, Object.fromEntries(tasks));
    }
    if (tasks.length < 2) {
      this.event("Odin", "Fallback", texts.fallback_auto);
      return roles(["Argus", "Omnis", "Athena"].slice(0, width));
    }
    return Object.fromEntries(tasks.slice(0, width));
  }
  /** What the reviewer and the writer read: figures, gaps, then reports. */
  brief(reports, missing) {
    let text = "";
    if (Object.keys(this.computed).length)
      text += this.fill("computed", { computed: JSON.stringify(this.computed) });
    if (missing.length) text += this.fill("missing", { agents: missing.join(", ") });
    return text + JSON.stringify(Object.fromEntries(reports));
  }
  /** The demo's last reply, with the simulated odds put in. */
  final(script) {
    const sim = this.results.Simulation,
      extra = this.scene.delivery_simulation;
    if (!sim || !extra) return script;
    const probability = percent(sim.probability_at_least_threshold);
    return script + "\n\n" + fill(extra, { probability, p05: sim.p05.toFixed(0) });
  }
  async solo() {
    const actor = this.s.solo,
      task = this.fill("solo") + (await this.calculate(actor));
    return this.ask(actor, "Delivery", task, this.final(this.sample(actor)));
  }
  async team() {
    const { mode, team } = this.s;
    const tasks = Object.entries(await this.dispatch());
    const results = await Promise.all(tasks.map(([a, t]) => this.worker(a, t)));
    let reports = tasks
      .map(([a], i) => [a, clip(results[i], 5200, this.network.texts.cut)])
      .filter(([, r]) => r);
    const missing = tasks.map(([a]) => a).filter((a, i) => !results[i]);
    if (!reports.length)
      throw new MissionError(`No specialist returned a report. ${this.reason}.`);
    if (mode === "Council") {
      const request = this.fill("cross_review", {
        reports: JSON.stringify(Object.fromEntries(reports)),
      });
      const replies = await Promise.all(
        reports.map(([a]) => this.ask(a, "Cross-review", request, this.scene.review)),
      );
      reports = reports.map(([a, r], i) => [
        a,
        r + (replies[i] ? "\nReview: " + clip(replies[i], 1600, this.network.texts.cut) : ""),
      ]);
    }
    let brief = this.brief(reports, missing);
    const critique = await this.ask(
      "Nemesis",
      "Challenge",
      this.fill("challenge", { brief }),
      this.sample("Nemesis"),
    );
    if (mode === "Adversarial" && critique) {
      // A hand-picked team without Athena revises its own plan.
      const author =
        !team.length || team.includes("Athena") ? "Athena" : reports[0][0];
      const revision = await this.ask(
        author,
        "Revision",
        this.fill("revision", { critique, brief }),
        this.scene.revision,
      );
      if (revision) brief += "\nRevision: " + revision;
    }
    return this.ask(
      "Odin",
      "Delivery",
      this.fill("delivery", { brief, critique: critique || "Unavailable" }),
      this.final(this.sample("Odin")),
    );
  }
  async run() {
    const answer = await (this.s.mode === "Solo" ? this.solo() : this.team());
    if (!answer) throw new MissionError(`Delivery failed. ${this.reason}.`);
    this.s.answer = answer;
    this.s.truncated = !!this.s.events.at(-1).truncated;
    this.s.status =
      this.s.truncated || this.s.events.some((e) => e.status === "failed")
        ? "partial"
        : "complete";
  }
}
