// Runs the network inside the browser when there is no Python server, as on GitHub
// Pages. It answers the same requests as app.py and keeps missions in this browser's
// storage. The provider key stays in this tab, or in memory only on a shared address.
import {
  HttpProvider,
  LIMIT,
  Mission,
  MissionError,
  Slots,
  clip,
  profile,
  salvage,
  settle,
  sleep,
} from "./engine.js";

const RUN = "odin.run.";
const MODES = ["Solo", "Swarm", "Council", "Adversarial"];
const CLOSED = "The page was closed or reloaded. Press Retry to run this mission again.";
const clone = (x) => JSON.parse(JSON.stringify(x));
const fail = (status, message) => Object.assign(Error(message), { status });

/** Storage can be blocked or full. Missions then live until the tab closes. */
function shelf(name) {
  const memory = new Map();
  let store = null;
  try {
    store = globalThis[name];
    store.setItem("odin.probe", "1");
    store.removeItem("odin.probe");
  } catch {
    store = null;
  }
  return {
    get: (k) => memory.get(k) ?? store?.getItem(k) ?? null,
    set(k, v) {
      try {
        if (!store) throw Error("No storage");
        store.setItem(k, v);
        memory.delete(k);
        return true;
      } catch {
        memory.set(k, v);
        return !store;
      }
    },
    remove(k) {
      memory.delete(k);
      store?.removeItem(k);
    },
    keys: () => [
      ...new Set([...memory.keys(), ...(store ? Object.keys(store) : [])]),
    ],
  };
}

/** Claude as the model, available when this page is open as a Claude artifact. */
class ClaudeProvider {
  constructor(sample) {
    this.sample = sample;
    this.model = "Claude";
    this.slots = new Slots(3);
  }
  async send(system, user, { signal, spend }) {
    for (let failures = 0; ; ) {
      try {
        return await this.slots.run(async () => {
          signal?.throwIfAborted();
          spend();
          const { text, truncated } = await this.sample(system + "\n\n" + user, {
            signal,
            cache: false,
          });
          if (!text?.trim()) throw new MissionError("Claude sent an empty reply");
          return { text: text.trim(), tokens: 0, truncated };
        });
      } catch (error) {
        signal?.throwIfAborted();
        if (error?.code === "rate_limited" && ++failures < 3) {
          await sleep(4000 * failures, signal);
          continue;
        }
        if (error?.code === "not_granted")
          throw new MissionError("Claude was not allowed to answer on this page");
        if (error?.code) throw new MissionError("Claude could not answer: " + error.code);
        throw error;
      }
    }
  }
}

/** A mission request with its defaults, or an error that names the field. */
export function check(input, network) {
  const body = {
    goal: "",
    mode: "Swarm",
    solo: "Odin",
    width: 4,
    team: [],
    custom: {},
    instructions: "",
    notes: "",
    csv: "",
    parent: "",
    scenario: "",
    seconds: 240,
    ...input,
  };
  const roster = network.agents.map((a) => a.name),
    taken = [...roster.map((n) => n.toLowerCase()), ...network.reserved],
    names = [...roster, ...Object.keys(body.custom)],
    whole = (n, low, high) => Number.isInteger(n) && n >= low && n <= high,
    size = (text) => [...text].length;
  // Sizes first, then meaning: the order app.py checks them in.
  for (const [problem, found] of [
    ["goal", !body.goal || size(body.goal) > 6000],
    ["mode", !MODES.includes(body.mode)],
    ["width", !whole(body.width, 2, 8)],
    ["team", body.team.length > 8],
    ["custom", Object.keys(body.custom).length > 8],
    ["instructions", size(body.instructions) > 2000],
    ["notes", size(body.notes) > 5000],
    ["csv", body.csv.length > 1e6],
    ["seconds", !whole(body.seconds, 15, 900)],
    ["goal", !body.goal.trim()],
    [
      "custom_name",
      Object.keys(body.custom).some(
        (k) => !/^[A-Za-z]{1,16}$/.test(k) || taken.includes(k.toLowerCase()),
      ),
    ],
    [
      "custom_role",
      Object.values(body.custom).some((v) => !v.trim() || size(v) > 600),
    ],
    ["solo", !names.includes(body.solo)],
    [
      "team",
      new Set(body.team).size !== body.team.length ||
        body.team.some((a) => !names.includes(a) || ["Odin", "Nemesis"].includes(a)),
    ],
    ["team_size", body.team.length > body.width],
  ])
    if (found) throw fail(422, network.problems[problem]);
  return body;
}

/**
 * shared: other sites live at this address, as on github.io. They can read anything
 * this page stores, so the key is then held in memory and never stored.
 */
export function createLocal(network, { shared = false, locks = null } = {}) {
  const runs = shelf("localStorage"),
    tab = shelf("sessionStorage"),
    jobs = new Map();
  const me = tab.get("odin.tab") || Math.random().toString(36).slice(2);
  tab.set("odin.tab", me);
  let claude = null,
    provider = null,
    choice = { kind: "demo" },
    asleep = null; // a provider that needs its key entered again

  function use(next) {
    choice = next;
    asleep = null;
    provider =
      next.kind === "key"
        ? new HttpProvider(next)
        : next.kind === "claude"
          ? claude
          : null;
  }
  try {
    const saved = JSON.parse(tab.get("odin.provider"));
    if (saved?.locked) asleep = saved;
    else use(saved || choice);
  } catch {
    use({ kind: "demo" });
  }

  /** Saved missions as they were written, newest first. */
  const stored = () =>
    runs
      .keys()
      .filter((k) => k.startsWith(RUN))
      .flatMap((k) => {
        try {
          return [JSON.parse(runs.get(k))];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.created - a.created);

  function save(state) {
    const text = JSON.stringify(state);
    // When storage is full, drop the oldest finished missions to make room.
    while (!runs.set(RUN + state.id, text)) {
      const oldest = stored()
        .filter((s) => s.id !== state.id && s.status !== "running")
        .pop();
      if (!oldest) break;
      runs.remove(RUN + oldest.id);
    }
  }

  /** True while some tab is still working on a mission. */
  async function alive(state) {
    const age = Date.now() / 1000 - state.created;
    if (age > state.seconds + 10) return false;
    if (!locks) return state.owner !== me;
    // A new mission takes a moment to get its lock.
    return age < 2 || (await locks.query()).held.some((l) => l.name === RUN + state.id);
  }
  async function refreshed(state) {
    if (jobs.has(state.id)) return jobs.get(state.id).state;
    if (state.status === "running" && !(await alive(state))) {
      settle(state, "interrupted");
      Object.assign(state, { status: "interrupted", error: CLOSED });
      salvage(state, network.texts);
      save(state);
    }
    return state;
  }
  async function load(id) {
    let state = jobs.get(id)?.state;
    try {
      state ||= JSON.parse(runs.get(RUN + id));
    } catch {
      runs.remove(RUN + id);
    }
    if (!state) throw fail(404, "Mission not found");
    return refreshed(state);
  }
  async function page(query) {
    const term = (query.get("q") || "").trim().toLowerCase(),
      before = +query.get("before") || Infinity;
    const found = stored()
      .filter((s) => s.created < before && s.goal.toLowerCase().includes(term))
      .slice(0, 100);
    return Promise.all(
      found.map(async (s) => {
        const { id, created, status, goal, mode } = await refreshed(s);
        return { id, created, status, goal, mode };
      }),
    );
  }

  async function execute(state, control) {
    const clock = setTimeout(
      () => control.abort("timeout"),
      state.seconds * 1000,
    );
    try {
      await new Mission(state, {
        network,
        provider,
        save,
        signal: control.signal,
      }).run();
    } catch (error) {
      if (control.signal.aborted) {
        state.status = control.signal.reason;
        if (state.status === "timeout")
          state.error = "Mission exceeded its time limit.";
      } else {
        const expected = error instanceof MissionError;
        if (!expected) console.error(error);
        state.status = "failed";
        state.error = expected ? error.message : "Mission failed.";
      }
    }
    clearTimeout(clock);
    settle(state, state.status);
    salvage(state, network.texts);
    save(state);
    jobs.delete(state.id);
  }

  /** Start a mission. The caller has checked its fields. */
  function launch(fields, stats, history) {
    if (jobs.size >= 3) throw fail(429, "3 missions are already running. Wait for one.");
    const state = {
      ...fields,
      id:
        globalThis.crypto?.randomUUID?.().replaceAll("-", "") ||
        Date.now().toString(36) + Math.random().toString(36).slice(2),
      owner: me,
      created: Date.now() / 1000,
      profile: stats,
      history,
      status: "running",
      events: [],
      calls: 0,
      tokens: 0,
      demo: !provider,
    };
    save(state);
    const job = { state, control: new AbortController() };
    jobs.set(state.id, job);
    job.done = execute(state, job.control);
    // Held until the mission ends, so other tabs can tell that it is still running.
    locks?.request(RUN + state.id, () => job.done);
    return state;
  }

  async function start(input) {
    const body = check(input, network);
    if (!provider) {
      // Scripted reports only fit their own mission, so the demo runs that goal.
      const scene =
        network.scenarios.find((s) => s.id === body.scenario) ||
        network.scenarios[0];
      Object.assign(body, {
        scenario: scene.id,
        goal: scene.goal,
        csv: scene.csv || "",
        notes: "",
        instructions: "",
      });
    }
    let stats = null;
    try {
      if (body.csv) stats = profile(body.csv.replace(/^\ufeff+/, ""));
    } catch (error) {
      throw fail(422, "Could not read the CSV. " + error.message);
    }
    const previous = body.parent ? await load(body.parent) : {},
      history = {};
    for (const k of ["goal", "answer"])
      if (previous[k])
        history[k] = clip(previous[k], 6000, network.texts.cut);
    const { csv, ...fields } = body;
    return launch(fields, stats, history);
  }

  /** Run a mission again with the same inputs, CSV summary included. */
  async function retry(id) {
    const old = await load(id);
    if (!provider && !old.demo)
      throw fail(409, "Connect a model to retry this mission.");
    const { csv, ...defaults } = check({ goal: old.goal }, network);
    const fields = Object.fromEntries(
      Object.keys(defaults).map((k) => [k, old[k] ?? defaults[k]]),
    );
    return launch(fields, old.profile, old.history || {});
  }

  /** Put missions from a backup file back. Returns how many were added. */
  function restore(missions) {
    const good = missions.filter(
      (s) =>
        typeof s?.id === "string" &&
        /^[a-z0-9]{8,64}$/.test(s.id) &&
        typeof s.goal === "string" &&
        typeof s.status === "string" &&
        Number.isFinite(s.created) &&
        Array.isArray(s.events),
    );
    for (const s of good) save(s);
    return { restored: good.length };
  }

  async function api(path, method = "GET", body) {
    const url = new URL(path, "http://local/"),
      [, name, id, action] = url.pathname.split("/");
    if (name === "config") {
      const model = provider?.model || "Sample";
      return {
        demo: !provider,
        claude: !!claude,
        reconnect: !!asleep,
        provider: { ...(asleep || choice), key: undefined },
        limit: LIMIT,
        agents: network.agents.map((a) => ({ ...a, model })),
      };
    }
    if (name === "backup")
      return method === "POST" ? restore(body.missions || []) : { missions: stored() };
    if (!id)
      return method === "POST" ? clone(await start(body)) : page(url.searchParams);
    if (action === "retry") return clone(await retry(id));
    if (action === "stop") {
      const job = jobs.get(id);
      job?.control.abort("cancelled");
      await job?.done;
    }
    if (method === "DELETE") {
      if (jobs.has(id)) throw fail(409, "Stop the mission before deleting it.");
      await load(id);
      runs.remove(RUN + id);
      return { deleted: id };
    }
    return clone(await load(id));
  }

  return {
    api,
    shared,
    /** Switch models: {kind: "demo"}, {kind: "claude"} or {kind: "key", url, model, key}. */
    connect(next) {
      use(next);
      const { key, ...rest } = next;
      tab.set(
        "odin.provider",
        JSON.stringify(shared && key ? { ...rest, locked: true } : next),
      );
    },
    /** One small request, so a wrong key or a blocked address shows up right away. */
    async test(next) {
      await new HttpProvider(next).send(
        "You are a connection test.",
        "Reply with the single word ready.",
        { signal: undefined, spend: () => {} },
      );
    },
    /** Model IDs the provider offers, or an empty list if it does not say. */
    async models({ url, key }) {
      try {
        const r = await fetch(url.replace(/\/+$/, "") + "/models", {
          headers: key ? { Authorization: "Bearer " + key } : {},
          signal: AbortSignal.timeout(10000),
        });
        return (await r.json()).data.map((m) => String(m.id)).sort();
      } catch {
        return [];
      }
    },
    offerClaude(sample) {
      claude = new ClaudeProvider(sample);
      if (!tab.get("odin.provider") || choice.kind === "claude")
        use({ kind: "claude" });
    },
    /** Remove every mission, agent, setting and key from this browser. */
    async erase() {
      const open = [...jobs.values()];
      for (const { control } of open) control.abort("cancelled");
      await Promise.all(open.map((job) => job.done));
      for (const store of [runs, tab])
        for (const k of store.keys()) if (k.startsWith("odin")) store.remove(k);
    },
  };
}
