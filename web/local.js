// Runs the network inside the browser when there is no Python server, as on GitHub
// Pages. It answers the same requests as app.py, keeps missions in this browser's
// storage and keeps the provider key in this tab only.
import {
  HttpProvider,
  LIMIT,
  Mission,
  MissionError,
  Slots,
  profile,
  settle,
  sleep,
} from "./engine.js";

const RUN = "odin.run.";
const MODES = ["Solo", "Swarm", "Council", "Adversarial"];
const clone = (x) => JSON.parse(JSON.stringify(x));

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

export function createLocal(network) {
  const runs = shelf("localStorage"),
    tab = shelf("sessionStorage"),
    jobs = new Map();
  const me = tab.get("odin.tab") || Math.random().toString(36).slice(2);
  tab.set("odin.tab", me);
  let claude = null,
    provider = null,
    choice = { kind: "demo" };

  function use(next) {
    choice = next;
    provider =
      next.kind === "key"
        ? new HttpProvider(next)
        : next.kind === "claude"
          ? claude
          : null;
  }
  try {
    use(JSON.parse(tab.get("odin.provider")) || choice);
  } catch {
    use({ kind: "demo" });
  }

  function save(state) {
    const text = JSON.stringify(state);
    // When storage is full, drop the oldest finished missions to make room.
    while (!runs.set(RUN + state.id, text)) {
      const oldest = list()
        .filter((s) => s.id !== state.id && s.status !== "running")
        .pop();
      if (!oldest) break;
      runs.remove(RUN + oldest.id);
    }
  }
  function load(id) {
    if (jobs.has(id)) return jobs.get(id).state;
    let state;
    try {
      state = JSON.parse(runs.get(RUN + id));
    } catch {
      runs.remove(RUN + id);
    }
    if (!state) throw Object.assign(Error("Mission not found"), { status: 404 });
    // A reload ends this tab's missions. Another tab's may still be working.
    const late = Date.now() / 1000 > state.created + state.seconds + 10;
    if (state.status === "running" && (state.owner === me || late)) {
      settle(state, "interrupted");
      state.status = "interrupted";
      state.error = "The page was closed or reloaded. Retry this mission.";
      save(state);
    }
    return state;
  }
  function list() {
    return runs
      .keys()
      .filter((k) => k.startsWith(RUN))
      .flatMap((k) => {
        try {
          return [load(k.slice(RUN.length))];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.created - a.created);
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
          state.error = "Mission exceeded time limit.";
      } else {
        if (!(error instanceof MissionError)) console.error(error);
        state.status = "failed";
        state.error =
          error instanceof MissionError ? error.message : "Mission failed.";
      }
    }
    clearTimeout(clock);
    settle(state, state.status);
    save(state);
    jobs.delete(state.id);
  }

  function start(input) {
    const body = {
      goal: "",
      mode: "Swarm",
      solo: "Odin",
      width: 4,
      team: [],
      custom: {},
      notes: "",
      csv: "",
      parent: "",
      scenario: "",
      seconds: 240,
      ...input,
    };
    const names = network.agents.map((a) => a.name);
    const allowed = [...names, ...Object.keys(body.custom)];
    if (
      !body.goal.trim() ||
      body.goal.length > 6000 ||
      body.notes.length > 5000 ||
      !MODES.includes(body.mode) ||
      !allowed.includes(body.solo) ||
      !(body.width >= 2 && body.width <= 8) ||
      !(body.seconds >= 15 && body.seconds <= 900) ||
      body.team.length > body.width ||
      new Set(body.team).size !== body.team.length ||
      body.team.some(
        (a) => !allowed.includes(a) || a === "Odin" || a === "Nemesis",
      ) ||
      Object.entries(body.custom).some(
        ([k, v]) =>
          names.includes(k) ||
          k in Object.prototype ||
          !/^[A-Za-z]{1,16}$/.test(k) ||
          !v.trim() ||
          v.length > 600,
      )
    )
      throw Error(
        "Invalid goal or agent selection. Check team size and unique names.",
      );
    if (jobs.size >= 3) throw Error("Three missions already active.");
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
      });
    }
    let stats = null;
    try {
      if (body.csv) stats = profile(body.csv.replace(/^\ufeff+/, ""));
    } catch {
      throw Error(
        "Invalid CSV. Use 1–40 unique columns and 1–20,000 rectangular data rows.",
      );
    }
    const previous = body.parent ? load(body.parent) : {};
    const history = {};
    for (const k of ["goal", "answer"])
      if (previous[k]) history[k] = previous[k].slice(0, 6000);
    const { csv, ...rest } = body;
    const state = {
      ...rest,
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
    const control = new AbortController();
    const job = { state, control };
    jobs.set(state.id, job);
    job.done = execute(state, control);
    return state;
  }

  async function api(path, method = "GET", body) {
    const [, id, action] = path.split("/");
    if (path === "config") {
      const model = provider?.model || "Sample";
      return {
        edition: "browser",
        demo: !provider,
        claude: !!claude,
        provider: { ...choice, key: undefined },
        limit: LIMIT,
        agents: network.agents.map((a) => ({ ...a, model })),
      };
    }
    if (path === "runs")
      return method === "POST"
        ? clone(start(body))
        : list().map(({ id, created, status, goal, mode }) => ({
            id,
            created,
            status,
            goal,
            mode,
          }));
    if (action === "stop") {
      const job = jobs.get(id);
      job?.control.abort("cancelled");
      await job?.done;
    }
    if (method === "DELETE") {
      if (jobs.has(id)) throw Error("Stop mission before deletion");
      runs.remove(RUN + id);
      return { deleted: id };
    }
    return clone(load(id));
  }

  return {
    api,
    /** Switch models: {kind: "demo"}, {kind: "claude"} or {kind: "key", url, model, key}. */
    connect(next) {
      use(next);
      tab.set("odin.provider", JSON.stringify(next));
    },
    /** One small request, so a wrong key or a blocked address shows up right away. */
    async test(next) {
      await new HttpProvider(next).send(
        "You are a connection test.",
        "Reply with the single word ready.",
        { signal: undefined, spend: () => {} },
      );
    },
    offerClaude(sample) {
      claude = new ClaudeProvider(sample);
      if (!tab.get("odin.provider") || choice.kind === "claude")
        use({ kind: "claude" });
    },
    /** Remove every mission and the key from this browser. */
    async erase() {
      const open = [...jobs.values()];
      for (const { control } of open) control.abort("cancelled");
      await Promise.all(open.map((job) => job.done));
      for (const store of [runs, tab])
        for (const k of store.keys()) if (k.startsWith("odin")) store.remove(k);
    },
  };
}
