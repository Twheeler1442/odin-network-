import { createLocal } from "./local.js";
import {
  esc,
  excerpt,
  histogram,
  markdown,
  profileTable,
  stepText,
  timeline,
  word,
} from "./view.js";

const $ = (id) => document.getElementById(id);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const paths = {
  network: "M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5M12 12v10",
  users:
    "M4 21v-3q0-5 6-5t6 5v3M10 3a4 4 0 1 0 .01 0M16 4q6 3 0 7M18 14q4 1 3 7",
  clock: "M3 11a9 9 0 1 1 2 7M3 5v6h5M12 7v6l4 2",
  help: "M12 3a9 9 0 1 0 .01 0M9.3 9.3q.4-2.5 2.9-2.5 2.7.1 2.7 2.4c0 2-2.9 2-2.9 4.3M12 17v.01",
  gear: "M9 2h6l1 3 3 1 2 4-2 2 2 3-2 4-3 0-1 3H9l-1-3H5l-2-4 2-3-2-2 2-4 3-1zM12 8a4 4 0 1 0 .01 0",
  plus: "M5 12h14M12 5v14",
  minus: "M5 12h14",
  focus: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  clip: "M20 11 11 20a5.7 5.7 0 0 1-8-8l10-10a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3l9-9",
  tune: "M3 7h5m4 0h9M3 17h10m4 0h4M8 4h4v6H8zM13 14h4v6h-4z",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  close: "M5 5l14 14M5 19 19 5",
  Odin: "M12 2 21 7v10l-9 5-9-5V7z M12 6 17 12 12 18 7 12Z M12 2v4M12 18v4",
  Argus: "M2 12Q12 -3 22 12Q12 27 2 12M12 9a3 3 0 1 0 .01 0",
  Omnis: "M3 20h18M6 16v-5M12 16V4M18 16V8",
  Apollo: "M7 6l-6 6 6 6M17 6l6 6-6 6M14 3l-4 18",
  Daedalus: "M12 3 2 20l10-4 10 4z M12 3v13",
  Midas: "M3 18l7-8 4 4 7-9M14 5h7v7",
  Athena: "M12 2 22 8 12 14 2 8z M2 12l10 6 10-6M2 16l10 6 10-6",
  Echo: "M3 10v4M7 6v12M12 2v20M17 7v10M21 10v4",
  Nemesis: "M12 2 3 6v5q0 7 9 11 9-4 9-11V6zM8 12l3 3 5-6",
};
const icon = (n) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[n] || paths.network}"/></svg>`;
for (const b of all("[data-icon]"))
  b.insertAdjacentHTML("afterbegin", icon(b.dataset.icon));
const colors = [
  "#b69bff",
  "#62cdfb",
  "#a291ff",
  "#56e2bf",
  "#f5b57d",
  "#f3d279",
  "#f58ac6",
  "#7ea7ff",
  "#ea898d",
];
const MODES = {
  Solo: "One agent answers directly. Fastest and cheapest.",
  Swarm: "Odin splits the goal, specialists work in parallel, Nemesis challenges them, Odin delivers.",
  Council: "Swarm, plus a round where specialists review each other.",
  Adversarial: "Swarm, plus Athena reworks the plan after the challenge.",
};
const PROVIDERS = {
  OpenRouter: "https://openrouter.ai/api/v1",
  OpenAI: "https://api.openai.com/v1",
  "Ollama on this computer": "http://localhost:11434/v1",
  Other: "",
};
const REPO = "https://github.com/Twheeler1442/odin-network-";
// Starting points for a new agent. Each says what to look at, what to return and
// what to avoid, which is what makes instructions work.
const TEMPLATES = {
  Customer:
    "Speak for the person who would use or buy this. Say what confuses them, what would make them quit, and the one change that would help most. Point to the exact part of the goal you mean. No praise.",
  Security:
    "Look for ways this could be abused or leak data. For each risk give the likely cause, how bad it would be and the cheapest fix. Rank them. If there is not enough detail to judge, say what is missing.",
  Editor:
    "Rewrite the key message so a busy person gets it in 20 seconds. Return a headline, three bullets and one call to action. Cut jargon. Keep every number exact.",
  Planner:
    "Turn the goal into a checklist. For each step give who should own it, how long it takes and how to tell it is done. Flag any step that depends on something missing.",
};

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
const memo = memory("sessionStorage"), // this tab
  shelf = memory("localStorage"); // this browser
const saveAgents = () => shelf.set("odin.agents", JSON.stringify(custom));

let config,
  run,
  local,
  ready = false,
  scenes = [],
  scene = 0,
  tab = "activity",
  zoom = 1,
  timer,
  parent = "",
  team = [],
  solo = "Odin",
  attached = null,
  custom = shelf.json("odin.agents", {}),
  { width = 4, seconds = 240, notes = "" } = memo.json("settings", {}),
  key = memo.get("odin") || "",
  generation = 0;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const inArtifact = () => !!window.claude;

function notify(message) {
  const box = $("dialog").open ? $("notice") : $("toast");
  box.textContent = message;
  box.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (box.hidden = true), 6000);
}
window.addEventListener("unhandledrejection", (e) =>
  notify(e.reason?.message || "Something went wrong."),
);

async function api(path, method = "GET", body) {
  if (local) return local.api(path, method, body);
  const r = await fetch("api/" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + key,
    },
    body: body && JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (r.ok) return data;
  if (r.status === 401) login();
  throw Object.assign(
    Error(
      r.status === 401
        ? "Enter your access token"
        : data.detail || "Server unavailable",
    ),
    { status: r.status },
  );
}

// ------------------------------------------------------------------- dialogs

function modal(title, html) {
  $("title").textContent = title;
  $("notice").hidden = true;
  $("panel").innerHTML = html;
  $("panel").scrollTop = 0;
  if (!$("dialog").open) $("dialog").showModal();
}
const closeModal = () => $("dialog").close();
$("close").onclick = closeModal;
$("dialog").onclick = (e) => {
  if (e.target === $("dialog")) closeModal();
};

function login() {
  modal(
    "Connect to Odin",
    `<form id="auth"><label>Server access token<input type="password" id="token" required autocomplete="current-password"></label><p>This is the ODIN_TOKEN set on the server, not your model provider's key.</p><button class="primary">Connect</button></form>`,
  );
  $("auth").onsubmit = (e) => {
    e.preventDefault();
    key = $("token").value.trim();
    memo.set("odin", key);
    closeModal();
    init();
  };
}

/** Choose the model for the browser edition. */
function connect() {
  const now = config.provider,
    kind = now.kind;
  const option = (value, title, text) =>
    `<label class="pick"><input type="radio" name="kind" value="${value}" ${kind === value ? "checked" : ""}><span><b>${title}</b>${text}</span></label>`;
  const named =
    Object.entries(PROVIDERS).find(([, url]) => url === now.url)?.[0] ||
    (now.url ? "Other" : "OpenRouter");
  modal(
    "Connect a model",
    `<form id="link">` +
      (config.claude
        ? option("claude", "Claude", "Real agents, using your Claude plan.")
        : "") +
      // Pages inside Claude cannot call other addresses, so a key is no use there.
      (inArtifact()
        ? ""
        : option("key", "Your own API key", "Real agents, billed by your provider.")) +
      `<div id="keys"><label>Provider<select id="provider">${Object.keys(PROVIDERS)
        .map((n) => `<option ${n === named ? "selected" : ""}>${n}</option>`)
        .join("")}</select></label>` +
      `<label>API address<input id="url" type="url" value="${esc(now.url || PROVIDERS[named])}" placeholder="https://host/v1"></label>` +
      `<label>Model ID<input id="model" value="${esc(now.model || "")}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Copy it from your provider's model list"></label>` +
      `<label>API key<input id="secret" type="password" autocomplete="off" placeholder="Leave blank for a local model"></label>` +
      `<p>The key stays in this tab and goes only to the address above. Closing the tab forgets it. A Swarm mission makes about 8 requests, and ${config.limit} is the most any mission can make.</p><p>Some providers turn away requests from web pages, OpenAI at times among them. If the test cannot reach yours, run Odin on your computer instead. The Guide shows how.</p></div>` +
      option("demo", "Scripted demo", "Three prepared missions. No key, no cost.") +
      `<button class="primary" id="go">Connect</button></form>`,
  );
  const sync = () => {
    const own = document.querySelector("[name=kind]:checked")?.value === "key";
    $("keys").hidden = !own;
    $("url").required = $("model").required = own;
    $("go").textContent = own ? "Test and connect" : "Use this";
  };
  for (const r of all("[name=kind]")) r.onchange = sync;
  // Coming from the demo, start on the first real option.
  if (kind === "demo") document.querySelector("[name=kind]").checked = true;
  $("provider").onchange = () => ($("url").value = PROVIDERS[$("provider").value]);
  sync();
  $("link").onsubmit = async (e) => {
    e.preventDefault();
    const next = { kind: document.querySelector("[name=kind]:checked").value };
    if (next.kind === "key") {
      Object.assign(next, {
        url: $("url").value.trim(),
        model: $("model").value.trim(),
        key: $("secret").value.trim(),
      });
      $("go").disabled = true;
      $("go").textContent = "Testing";
      try {
        await local.test(next);
      } catch (error) {
        return notify(error.message + ".");
      } finally {
        if ($("go")) {
          $("go").disabled = false;
          sync();
        }
      }
    }
    local.connect(next);
    closeModal();
    await refresh();
    if (!run) $("fresh").click();
  };
}

const RUN_STEPS = {
  "Mac or Linux":
    "git clone https://github.com/Twheeler1442/odin-network-.git\ncd odin-network-\npython3 start.py",
  Windows:
    "git clone https://github.com/Twheeler1442/odin-network-.git\ncd odin-network-\npy start.py",
};
$("guide").onclick = () => {
  const steps = [
    ["Pick a goal", "Type one, or choose a starter mission. Attach a CSV or a text file if it helps."],
    ["Pick a mode", "Swarm suits most goals. The list below says when to use the others."],
    ["Launch and watch", "The map lights up as agents work. Tap an agent to read what it wrote."],
    ["Read the result", "Output has the report and any charts. Telemetry shows who worked when."],
  ];
  modal(
    "How Odin works",
    `<ol class="steps">${steps.map(([b, t]) => `<li><b>${b}</b>${t}</li>`).join("")}</ol>` +
      `<button class="primary" id="try">${config?.demo ? "Run the demo" : "Load a starter mission"}</button>` +
      `<h3>Build your own agent</h3><p>An agent is a name and a set of instructions. Start from a template or write your own, then launch it alone or put it on a team. Odin reads its instructions when he assigns work.</p>` +
      `<button id="first">Build an agent</button>` +
      `<h3>Modes</h3><dl>${Object.entries(MODES)
        .map(([m, t]) => `<dt>${m}</dt><dd>${t}</dd>`)
        .join("")}</dl>` +
      `<h3>Run it on your computer</h3><p>You need Python 3.11 or newer and Git. The last command sets everything up and opens the workspace.</p>` +
      Object.entries(RUN_STEPS)
        .map(
          ([os, code]) =>
            `<div class="snippet"><span>${os}</span><button type="button" data-copy="${esc(code)}">Copy</button><pre class="code"><code>${esc(code)}</code></pre></div>`,
        )
        .join("") +
      `<p><a href="${REPO}#readme" target="_blank" rel="noopener noreferrer">Full setup guide and source on GitHub</a></p>`,
  );
  for (const b of all("[data-copy]")) b.onclick = () => copy(b.dataset.copy, b);
  $("first").onclick = () => config && build();
  $("try").onclick = () => {
    closeModal();
    $("fresh").click();
    if (config?.demo) $("composer").requestSubmit();
    else pickScene(0);
  };
};

async function copy(text, button) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Copy blocked";
  }
  setTimeout(() => (button.textContent = label), 1600);
}
function download(name, text, type = "text/plain") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// -------------------------------------------------------------------- agents

function roster() {
  return [
    ...config.agents,
    ...Object.entries({ ...custom, ...run?.custom }).map(([name, role]) => ({
      name,
      role,
      label: "Specialist",
    })),
  ];
}

function draw() {
  if (!config) return;
  const g = $("graph"),
    w = g.clientWidth,
    h = g.clientHeight;
  const active = run?.status === "running",
    states = {};
  for (const e of run?.events || []) {
    // An agent can have two steps open at once. Busy wins until both finish.
    if (states[e.agent]?.status !== "running") states[e.agent] = e;
  }
  const nodes = roster().filter(
    (a, i) =>
      i < config.agents.length || states[a.name] || team.includes(a.name),
  );
  const n = nodes.length - 1,
    cx = w / 2,
    cy = h / 2 - 9,
    rx = Math.min(w * 0.39, h * 0.74) * zoom,
    ry = Math.min(h * 0.354, rx * 0.96) * zoom,
    still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let svg = `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true">`,
    html = "";
  for (const scale of [0.45, 0.73, 1, 1.2])
    svg += `<ellipse cx="${cx}" cy="${cy}" rx="${rx * scale}" ry="${ry * scale}" stroke="#9387da" opacity=".18" stroke-dasharray="${scale === 1 ? "0" : "3 6"}"/>`;
  nodes.forEach(({ name, label }, i) => {
    const angle = ((i - 1) * Math.PI * 2) / n,
      x = cx + (i ? rx * Math.sin(angle) : 0),
      y = cy - (i ? ry * Math.cos(angle) : 0),
      c = colors[i % colors.length],
      step = states[name],
      busy = active && step?.status === "running",
      state = busy
        ? "busy"
        : { complete: "done", failed: "failed" }[step?.status] || "";
    if (i) {
      const d = `M${cx} ${cy} L${x} ${y}`;
      svg += `<path stroke="${c}" opacity="${busy ? 1 : 0.32}" d="${d}"/>`;
      if (!still)
        svg += `<circle r="${busy ? 3 : 1.7}" fill="${c}" stroke="none"><animateMotion path="${d}" dur="${busy ? 1 : 5 + (i % 3)}s" begin="-${i * 1.4}s" repeatCount="indefinite"/></circle>`;
    }
    html +=
      `<button data-name="${esc(name)}" class="node ${i ? "" : "core"} ${state}" ` +
      `aria-label="${esc(name)}, ${esc(label)}${step ? ", " + word(busy ? "running" : step.status) : ""}" ` +
      `style="left:${x}px;top:${y}px;--c:${c}"><i>${icon(name)}</i><b>${esc(name)}</b>` +
      `<small>${esc(busy ? step.stage : label)}</small></button>`;
  });
  g.innerHTML = svg + "</svg>" + html;
  for (const b of all("button", g)) b.onclick = () => agentInfo(b.dataset.name);
  const busy = Object.values(states).filter((e) => e.status === "running");
  $("legend").textContent =
    `${nodes.length} agents · ` + (active ? `${busy.length} active` : "Ready");
}
new ResizeObserver(draw).observe($("graph"));
for (const [id, delta] of [
  ["minus", -0.1],
  ["plus", 0.1],
  ["reset", 0],
])
  $(id).onclick = () => {
    zoom = delta ? Math.max(0.7, Math.min(1.14, zoom + delta)) : 1;
    draw();
  };

function agentInfo(name) {
  const a = roster().find((x) => x.name === name),
    work = (run?.events || []).filter((e) => e.agent === name),
    worker = !["Odin", "Nemesis"].includes(name),
    mine = !!custom[name];
  modal(
    `${name} / ${a.label}`,
    `<p>${esc(a.role)}</p><p>Model: ${esc(a.model || "Default")}</p>` +
      `<div class="row"><button id="direct" class="primary">Launch alone</button>` +
      (worker ? '<button id="join">Add to a team</button>' : "") +
      `</div>` +
      (mine
        ? '<div class="row minor"><button id="revise">Edit</button><button id="entry">Copy as JSON</button><button id="retire">Remove</button></div>'
        : "") +
      (mine && config.demo
        ? "<p>The demo has no script for agents you build. Connect a model to hear from this one.</p>"
        : "") +
      (work.length ? "<h3>In this mission</h3>" + steps(work) : ""),
  );
  $("direct").onclick = () => {
    solo = name;
    adopt(a);
    $("mode").value = "Solo";
    context();
    closeModal();
    $("goal").focus();
  };
  if (worker)
    $("join").onclick = () => {
      adopt(a);
      if ($("mode").value === "Solo") $("mode").value = "Swarm";
      if (!team.includes(name)) team = [...team, name].slice(-width);
      context();
      $("team").click();
    };
  if (!mine) return;
  $("revise").onclick = () => build(name);
  // The same shape network.json uses, for making an agent permanent.
  $("entry").onclick = () =>
    copy(
      JSON.stringify({ name, label: "Specialist", role: custom[name] }, null, 2),
      $("entry"),
    );
  confirmed($("retire"), "Remove for good?", () => {
    delete custom[name];
    team = team.filter((x) => x !== name);
    if (solo === name) solo = "Odin";
    saveAgents();
    context();
    draw();
    closeModal();
  });
}
/** Keep an agent that came with an older mission, so it can be used again. */
function adopt(a) {
  if (a.model || custom[a.name]) return;
  custom[a.name] = a.role;
  saveAgents();
}
/** Form for a new agent, or for editing one you built. */
function build(name = "") {
  modal(
    name ? `Edit ${name}` : "Build an agent",
    `<form id="add">` +
      (name
        ? ""
        : `<div class="small">START FROM</div><div class="row minor">${Object.keys(
            TEMPLATES,
          )
            .map((t) => `<button type="button" data-template="${t}">${t}</button>`)
            .join("")}</div>`) +
      `<label>Name<input required id="name" pattern="[A-Za-z]{1,16}" title="Letters only, up to 16" autocomplete="off" value="${esc(name)}" ${name ? "readonly" : ""}></label>` +
      `<label>Instructions<textarea required maxlength="600" id="role" rows="6" placeholder="Check every plan for accessibility. List each barrier, who it blocks and the simplest fix. Skip anything you cannot tie to the goal.">${esc(custom[name] || "")}</textarea></label>` +
      `<p>Say what to look at, what to return and what to avoid. Up to 600 characters. Saved in this browser.</p>` +
      `<button class="primary">${name ? "Save" : "Build agent"}</button></form>`,
  );
  for (const b of all("[data-template]"))
    b.onclick = () => {
      $("name").value = b.dataset.template;
      $("role").value = TEMPLATES[b.dataset.template];
    };
  $("add").onsubmit = (e) => {
    e.preventDefault();
    const title = $("name").value;
    if (
      !name &&
      (roster().some((a) => a.name.toLowerCase() === title.toLowerCase()) ||
        title in Object.prototype)
    )
      return notify("That name is taken. Pick another.");
    if (!name && Object.keys(custom).length >= 8)
      return notify("You have 8 agents, which is the limit. Remove one first.");
    custom[title] = $("role").value.trim();
    saveAgents();
    draw();
    agentInfo(title);
  };
}
$("agents").onclick = () => {
  if (!config) return;
  modal(
    "Agent directory",
    '<button id="create" class="primary">+ Build an agent</button>' +
      roster()
        .map(
          (a) =>
            `<button class="card" data-agent="${esc(a.name)}"><div class="row">${icon(a.name)}<strong>${esc(a.name)}</strong> · ${esc(a.label)}</div><span>${esc(a.role)}</span></button>`,
        )
        .join(""),
  );
  for (const b of all("[data-agent]"))
    b.onclick = () => agentInfo(b.dataset.agent);
  $("create").onclick = () => build();
};
$("settings").onclick = () => {
  if (!config) return;
  modal(
    "Settings",
    (local
      ? `<div class="card line"><span>Model: <b>${config.demo ? "Scripted demo" : esc(config.agents[0].model)}</b></span><button id="switch">Change</button></div>`
      : `<p>Model: ${esc(config.agents[0].model)}. Model routing and API keys are set on the server.</p>`) +
      `<form id="limits"><label>Specialist limit (2 to 8)<input required type="number" min="2" max="8" id="width" value="${width}"></label><label>Time limit in seconds<input required type="number" min="15" max="900" id="seconds" value="${seconds}"></label><label>Standing instructions<textarea maxlength="5000" id="notes" placeholder="Context every mission should have">${esc(notes)}</textarea></label><p>These apply to this tab. Each mission can make up to ${config.limit} model calls. ${
        local
          ? "Missions are saved in this browser only."
          : "Reports and file summaries are stored in the shared workspace."
      }</p><div class="row"><button class="primary">Save settings</button><button type="button" id="logout">${local ? "Erase everything here" : "Clear session"}</button></div></form>`,
  );
  if ($("switch")) $("switch").onclick = connect;
  $("limits").onsubmit = (e) => {
    e.preventDefault();
    width = +$("width").value;
    seconds = +$("seconds").value;
    notes = $("notes").value;
    memo.set("settings", JSON.stringify({ width, seconds, notes }));
    team = team.slice(0, width);
    context();
    closeModal();
  };
  confirmed($("logout"), local ? "Erase missions and key?" : "Clear it?", async () => {
    generation++;
    await local?.erase();
    for (const k of ["odin", "settings", "last"]) memo.set(k);
    shelf.set("odin.agents");
    location.reload();
  });
};
/** Ask for a second click before something that cannot be undone. */
function confirmed(button, question, fn) {
  const label = button.textContent;
  let armed;
  button.onclick = () => {
    if (armed) {
      clearTimeout(armed);
      return fn();
    }
    button.textContent = question;
    button.classList.add("danger");
    armed = setTimeout(() => {
      armed = 0;
      button.textContent = label;
      button.classList.remove("danger");
    }, 4000);
  };
}
$("team").onclick = () => {
  if (!config) return;
  const single = $("mode").value === "Solo";
  const agents = roster()
    .filter(
      (a) =>
        (single || !["Odin", "Nemesis"].includes(a.name)) &&
        (a.model || custom[a.name]),
    )
    .sort((a, b) => !!custom[b.name] - !!custom[a.name]); // yours first
  modal(
    "Mission team",
    `<p>${
      single
        ? "Choose one agent."
        : `Choose up to ${width} specialists, and Odin will brief each one. Leave blank to let Odin choose.`
    }</p>` +
      agents
        .map(
          (a) =>
            `<label class="pick"><input name="staff" type="${single ? "radio" : "checkbox"}" value="${esc(a.name)}" ${(single ? solo === a.name : team.includes(a.name)) ? "checked" : ""}><span><b>${esc(a.name)}</b>${esc(a.label)}</span></label>`,
        )
        .join("") +
      '<button class="primary" id="apply">Apply</button>',
  );
  $("apply").onclick = () => {
    const selection = all("[name=staff]:checked").map((i) => i.value);
    if (!single && selection.length > width)
      return notify(`Pick up to ${width}, or raise the limit in Settings.`);
    if (single) solo = selection[0] || "Odin";
    else team = selection;
    context();
    closeModal();
    draw();
  };
};

// ------------------------------------------------------------------ composer

function context() {
  $("team").innerHTML =
    icon("tune") +
    `<span>${
      $("mode").value === "Solo"
        ? esc(solo)
        : team.length
          ? team.length + " selected"
          : "Auto team"
    }</span>`;
  $("mode").title = MODES[$("mode").value];
  $("context").innerHTML =
    (parent
      ? '<button type="button" id="detach">Prior mission ×</button>'
      : "") +
    (attached
      ? `<button type="button" id="remove">${esc(attached.name.slice(0, 32))} ×</button>`
      : "");
  if ($("detach"))
    $("detach").onclick = () => {
      parent = "";
      context();
    };
  if ($("remove")) $("remove").onclick = () => attach(null);
  for (const b of all("[data-scene]", $("scenes")))
    b.setAttribute("aria-pressed", !!config?.demo && +b.dataset.scene === scene);
}
function attach(file) {
  attached = file;
  $("file").value = "";
  context();
}
/** Fill the composer from a starter mission, with its sample file if it has one. */
function pickScene(i) {
  const s = scenes[i];
  scene = i;
  $("goal").value = s.goal;
  attached =
    s.csv && !config.demo ? { name: s.file, text: async () => s.csv } : null;
  context();
  $("goal").focus({ preventScroll: true });
}
$("mode").onchange = context;
$("file").onchange = () => {
  const file = $("file").files[0];
  if (file) attached = file;
  context();
};
$("attach").onclick = () => $("file").click();
$("composer").ondragover = (e) => e.preventDefault();
$("composer").ondrop = (e) => {
  e.preventDefault();
  if (config?.demo) return notify(demoOnly());
  if (e.dataTransfer.files[0]) attach(e.dataTransfer.files[0]);
};
const demoOnly = () =>
  "The demo runs prepared missions. " +
  (local
    ? "Connect a model to run your own."
    : "Set ODIN_MODEL on the server to run your own.");
$("goal").onkeydown = (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey))
    return $("composer").requestSubmit();
  if ($("goal").readOnly && e.key.length === 1 && !e.metaKey && !e.ctrlKey)
    notify(demoOnly());
};

// ---------------------------------------------------------------------- feed

function steps(items) {
  return items
    .map((e, i) => {
      const text = stepText(e),
        running = e.status === "running",
        body = e.data?.bins
          ? histogram(e.data) + `<p>${esc(e.text)}</p>`
          : markdown(text || (running ? "Working on it." : "No text."));
      return (
        `<details data-event="${i}" class="step ${esc(e.status)}"><summary><i aria-hidden="true"></i><span><b>${esc(e.agent)}</b> ${esc(e.stage)}</span>` +
        `<time>${e.seconds != null ? e.seconds.toFixed(1) + " s" : running ? "working" : ""}</time>` +
        `<small>${["complete", "running"].includes(e.status) ? "" : `<em>${word(e.status)}</em> `}${esc(excerpt(text))}</small></summary>` +
        `<div class="md">${body}${e.truncated ? "<p><em>Cut short by the token limit.</em></p>" : ""}</div></details>`
      );
    })
    .join("");
}

function standby(feed) {
  const demo = config.demo;
  feed.innerHTML =
    tab === "activity"
      ? `<h3>${demo ? "See a mission run" : "Ready for a mission"}</h3><p>${
          demo
            ? "Agents in this demo read from a script, so nothing is sent anywhere. The simulation and the CSV summary are calculated for real."
            : "Describe a goal. Odin assembles a team, compares what they find and has the result challenged before you see it."
        }</p><div class="small space">STARTER MISSIONS</div>` +
        scenes
          .map(
            (s, i) =>
              `<button class="card" data-scene="${i}"><div class="row">${icon(s.icon)}<strong>${esc(s.title)}</strong></div><span>${esc(s.goal)}</span></button>`,
          )
          .join("") +
        '<div class="small space">WORKFLOW</div><p>Dispatch → Parallel analysis → Challenge → Delivery</p>'
      : `<p>Launch a mission to see ${tab === "stats" ? "who worked when and what it used." : "the final report."}</p>`;
  for (const b of all("[data-scene]", feed))
    b.onclick = () => pickScene(+b.dataset.scene);
}

const EXTENSIONS = {
  python: "py",
  py: "py",
  javascript: "js",
  js: "js",
  typescript: "ts",
  ts: "ts",
  html: "html",
  css: "css",
  json: "json",
  sql: "sql",
  bash: "sh",
  sh: "sh",
};
const asMarkdown = (r) =>
  `# ${r.goal}\n\n${r.demo ? "Scripted demonstration\n\n" : ""}${r.answer || r.status}\n\n` +
  r.events
    .filter((e) => e.text)
    .map((e) => `## ${e.agent} / ${e.stage}\n\n${e.text}`)
    .join("\n\n") +
  (r.profile
    ? "\n\n## CSV summary\n\n```json\n" +
      JSON.stringify(r.profile, null, 2) +
      "\n```"
    : "") +
  "\n";

function action(label, fn) {
  const b = document.createElement("button");
  b.textContent = label;
  b.onclick = () => fn(b);
  $("actions").append(b);
  return b;
}

function render() {
  draw();
  $("status").textContent = run ? word(run.status) : "Standby";
  $("status").dataset.state = run?.status || "";
  document.title =
    (run?.status === "running" ? "Working · " : "") + "Odin Network";
  renderFeed();
  renderActions();
}

function renderFeed() {
  const feed = $("feed"),
    opened = all("details[open]", feed).map((x) => x.dataset.event),
    running = run?.status === "running";
  if (!run) return standby(feed);
  const sims = run.events.filter((e) => e.data?.bins);
  feed.innerHTML =
    `<div class="small">${run.demo ? "SCRIPTED DEMO · " : ""}${esc(run.mode.toUpperCase())}</div><h3 class="goal">${esc(run.goal)}</h3>` +
    (run.error ? `<p class="error">${esc(run.error)}</p>` : "") +
    (tab === "activity" ? steps(run.events) : "") +
    (tab === "report"
      ? `<div class="md">${run.answer ? markdown(run.answer) : `<p>${running ? "The report appears here when the agents finish." : "No final output."}</p>`}</div>` +
        sims.map((e) => histogram(e.data)).join("")
      : "") +
    (tab === "stats" ? timeline(run) : "") +
    (run.profile && tab !== "stats"
      ? `<details data-event="csv"><summary>CSV summary · ${run.profile.rows} rows</summary>${profileTable(run.profile)}</details>`
      : "");
  for (const d of all("details", feed))
    d.open = opened.includes(d.dataset.event);
}

function renderActions() {
  $("actions").innerHTML = "";
  if (!run) return;
  if (run.status === "running") {
    action("Stop mission", async () => {
      const id = run.id;
      await api(`runs/${id}/stop`, "POST", {});
      if (run?.id === id) watch(id);
    });
    return;
  }
  if (tab === "report" && run.answer) {
    action("Copy report", (b) => copy(run.answer, b));
    if (!inArtifact())
      for (const [, lang, code] of run.answer.matchAll(
        /```([\w+#-]*)\n([\s\S]*?)```/g,
      )) {
        const ext = EXTENSIONS[lang.toLowerCase()] || "txt";
        action("Save ." + ext, () => download("odin-output." + ext, code));
      }
  }
  if (run.answer && !run.demo && !config.demo)
    action("Follow up", () => {
      parent = run.id;
      context();
      $("goal").focus();
    });
  if (!config.demo)
    action("Reuse goal", () => {
      Object.assign(custom, run.custom);
      saveAgents();
      $("goal").value = run.goal;
      $("mode").value = run.mode;
      ({ team, solo } = run);
      width = Math.max(width, team.length);
      context();
      draw();
      $("goal").focus();
    });
  if (inArtifact()) action("Copy everything", (b) => copy(asMarkdown(run), b));
  else
    action("Export", () =>
      download(`odin-${run.id}.md`, asMarkdown(run), "text/markdown"),
    );
  confirmed(action("Delete"), "Delete for good?", async () => {
    await api("runs/" + run.id, "DELETE");
    $("fresh").click();
  });
}

// Hover, touch or focus on a chart mark puts its value in the caption.
function read(e) {
  const mark = e.target.closest?.("[data-tip]"),
    figure = (mark || e.target).closest?.("figure");
  const line = figure?.querySelector(".readout");
  if (line) line.textContent = mark ? mark.dataset.tip : line.dataset.rest;
}
for (const type of ["pointerover", "pointerdown"])
  document.addEventListener(type, read);

function select(t) {
  if (!config) return;
  tab = t;
  for (const id of ["activity", "report", "stats"]) {
    $(id).classList.toggle("current", t === id);
    $(id).setAttribute("aria-current", t === id);
  }
  render();
  $("feed").scrollTop = 0;
}
for (const t of ["activity", "report", "stats"]) $(t).onclick = () => select(t);

/** Follow a mission until it ends. A dropped connection is retried, not fatal. */
async function watch(id) {
  const ticket = ++generation;
  memo.set("last", id);
  let seen = "",
    live = false,
    misses = 0;
  while (ticket === generation) {
    let state;
    try {
      state = await api("runs/" + id);
    } catch (error) {
      if (ticket !== generation || error.status === 401) return;
      if (error.status === 404) {
        memo.set("last");
        run = null;
        return render();
      }
      if (error.status && error.status < 500) throw error;
      $("status").textContent = "Reconnecting";
      await pause(Math.min(10000, 1000 * 2 ** misses++));
      seen = "";
      continue;
    }
    if (ticket !== generation) return;
    misses = 0;
    run = state;
    const mark = run.status + run.events.map((e) => e.status).join();
    if (mark !== seen) render();
    else if (tab === "stats") renderFeed();
    seen = mark;
    if (run.status !== "running") {
      // Show the result as it lands, unless the reader has moved to another tab.
      if (live && run.answer && tab === "activity") {
        select("report");
        if (innerWidth <= 960)
          document.querySelector("aside").scrollIntoView({ behavior: "smooth" });
      }
      return;
    }
    live = true;
    await pause(local ? 250 : 750);
  }
}

$("history").onclick = async () => {
  if (!config) return;
  const history = await api("runs");
  modal(
    "Mission history",
    history.length
      ? `<input id="find" type="search" placeholder="Search goals" aria-label="Search goals"><div id="past"></div>`
      : "<p>No saved missions yet.</p>",
  );
  if (!history.length) return;
  const show = () => {
    const term = $("find").value.trim().toLowerCase(),
      found = history.filter((r) => r.goal.toLowerCase().includes(term));
    $("past").innerHTML =
      found
        .map(
          (r) =>
            `<button class="card" data-run="${esc(r.id)}">${esc(r.goal.slice(0, 110))}<span>${new Date(r.created * 1000).toLocaleString()} · ${esc(r.mode)} · ${word(r.status)}</span></button>`,
        )
        .join("") || "<p>No goal matches that.</p>";
    for (const b of all("[data-run]"))
      b.onclick = () => {
        parent = "";
        context();
        closeModal();
        select("activity");
        watch(b.dataset.run);
      };
  };
  $("find").oninput = show;
  show();
};
$("home").onclick = () => $("goal").focus();
$("fresh").onclick = () => {
  generation++;
  memo.set("last");
  run = null;
  parent = "";
  attached = null;
  $("file").value = "";
  $("goal").value = config?.demo ? scenes[scene].goal : "";
  context();
  select("activity");
  $("goal").focus({ preventScroll: true });
};
$("composer").onsubmit = async (e) => {
  e.preventDefault();
  if (!config || $("launch").disabled) return;
  $("launch").disabled = true;
  try {
    let csv = "",
      instructions = notes;
    if (attached) {
      if (attached.size > 1000000) throw Error("File limit is 1 MB.");
      if (/\.csv$/i.test(attached.name)) csv = await attached.text();
      else if (/\.(txt|md)$/i.test(attached.name))
        instructions += "\n" + (await attached.text());
      else throw Error("Attach CSV, TXT or Markdown.");
    }
    if (instructions.length > 5000)
      throw Error("Text plus instructions must fit 5,000 characters.");
    run = await api("runs", "POST", {
      goal: $("goal").value.trim(),
      mode: $("mode").value,
      width,
      team,
      custom,
      solo,
      seconds,
      notes: instructions,
      csv,
      parent,
      scenario: config.demo ? scenes[scene].id : "",
    });
    parent = "";
    attached = null;
    $("file").value = "";
    if (!config.demo) $("goal").value = "";
    context();
    select("activity");
    watch(run.id);
    if (innerWidth <= 960) $("status").scrollIntoView({ behavior: "smooth" });
  } finally {
    $("launch").disabled = false;
  }
};

// --------------------------------------------------------------------- start

/** Apply the current model: demo or live, server or browser. */
async function refresh() {
  config = await api("config");
  const demo = config.demo,
    goal = $("goal");
  $("connection").textContent = demo
    ? "Demo mode"
    : local
      ? config.agents[0].model
      : "Connected";
  $("connection").classList.toggle("sample", demo);
  $("connection").title = local ? "Change model" : "Settings";
  $("connection").onclick = local ? connect : $("settings").onclick;
  $("foot").innerHTML = demo
    ? "Scripted demo. " +
      (local
        ? '<button type="button" class="link" id="upgrade">Connect a model</button> to run your own goals.'
        : "Set ODIN_MODEL on the server to run your own goals.")
    : (matchMedia("(hover: hover)").matches
        ? "Ctrl or ⌘ + Enter to launch. "
        : "") + "Goals, text and CSV summaries go to your model provider.";
  if ($("upgrade")) $("upgrade").onclick = connect;
  if (demo !== goal.readOnly) goal.value = demo ? scenes[scene].goal : "";
  goal.readOnly = demo;
  $("attach").hidden = demo;
  $("launch").innerHTML =
    icon("arrow") + `<span>${demo ? "Run demo" : "Launch mission"}</span>`;
  $("scenes").hidden = false;
  $("scenes").innerHTML = scenes
    .map(
      (s, i) => `<button type="button" data-scene="${i}">${esc(s.title)}</button>`,
    )
    .join("");
  for (const b of all("[data-scene]", $("scenes")))
    b.onclick = () => pickScene(+b.dataset.scene);
  context();
  render();
}

/** True when this page is on a static host and has to run the network itself. */
async function isStatic() {
  if (inArtifact()) return true;
  const r = await fetch("api/config", {
    headers: { Authorization: "Bearer " + key },
  });
  if (r.status === 404) return true;
  // Some static hosts answer every address with the page itself.
  return r.ok && !r.headers.get("content-type")?.includes("json");
}

async function init() {
  try {
    if (!ready) {
      const network = await (await fetch("network.json")).json();
      scenes = network.scenarios;
      if (await isStatic()) {
        local = createLocal(network);
        // Resolves only inside Claude, where the agents can run on Claude itself.
        window.claude?.use?.("sample").then((sample) => {
          if (!sample) return;
          local.offerClaude(sample);
          if (run?.status !== "running") refresh();
        });
      }
      ready = true;
    }
    await refresh();
  } catch (error) {
    if (error.status === 401) return;
    $("connection").textContent = "Offline";
    notify(
      error.status ? error.message : "Could not reach the server. Retrying.",
    );
    await pause(4000);
    return init();
  }
  if (memo.get("last")) await watch(memo.get("last"));
}
init();
