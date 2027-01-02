// What the page knows, where it remembers it, and how it talks to Odin.

/** Browser memory. Some embedded pages block storage, so failures are ignored. */
const memory = (name) => ({
  get(k) {
    try {
      return window[name].getItem(k);
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      if (v == null) window[name].removeItem(k);
      else window[name].setItem(k, v);
    } catch {
      // Nothing to remember it in.
    }
  },
  json(k, fallback) {
    try {
      return JSON.parse(this.get(k)) || fallback;
    } catch {
      return fallback;
    }
  },
});
export const memo = memory("sessionStorage"); // this tab
export const shelf = memory("localStorage"); // this browser

const saved = shelf.json("odin.settings", {});
export const app = {
  config: null, // the model and roster in use
  network: null, // network.json
  local: null, // the browser edition's API, or null on a server
  run: null, // the mission on screen
  tab: "activity",
  scene: 0,
  parent: "",
  team: [],
  solo: "Odin",
  attached: null,
  custom: shelf.json("odin.agents", {}), // agents built here
  width: saved.width || 4,
  seconds: saved.seconds || 240,
  instructions: saved.instructions || "",
  key: memo.get("odin") || "", // server access token
  watching: 0, // changes whenever the page follows another mission
  /** Filled in by app.js: what to do when the server wants a token. */
  locked() {},
};

export const MODES = {
  Solo: "One agent answers directly. Fastest and cheapest.",
  Swarm: "Odin splits the goal, specialists work in parallel, Nemesis challenges them, Odin delivers.",
  Council: "Swarm, plus a round where specialists review each other.",
  Adversarial: "Swarm, plus one agent reworks the plan after the challenge.",
};
export const REPO = "https://github.com/Twheeler1442/odin-network-";
export const inArtifact = () => !!window.claude;

const seen = new Map(); // newest copy of each mission, with its ETag

/** Call the server, or the browser edition that answers in the same way. */
export async function api(path, method = "GET", body) {
  if (app.local) return app.local.api(path, method, body);
  const known = method === "GET" && seen.get(path);
  const r = await fetch("api/" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + app.key,
      ...(known && { "If-None-Match": known.tag }),
    },
    body: body && JSON.stringify(body),
  });
  if (known && r.status === 304) return known.data;
  const data = await r.json().catch(() => ({}));
  if (r.ok) {
    const tag = r.headers.get("etag");
    if (tag) {
      seen.clear();
      seen.set(path, { tag, data });
    }
    return data;
  }
  if (r.status === 401) app.locked();
  throw Object.assign(Error(data.detail || "Server unavailable"), {
    status: r.status,
  });
}
