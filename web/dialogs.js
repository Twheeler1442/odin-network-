// Sign-in, model connection, guide, settings and history.
import { build, removeAgents, saveAgent } from "./agents.js";
import { context, pickScene } from "./composer.js";
import { api, app, inArtifact, memo, MODES, REPO, shelf } from "./state.js";
import {
  $,
  all,
  closeModal,
  confirmed,
  copy,
  download,
  modal,
  notify,
} from "./ui.js";
import { esc, word } from "./view.js";

const PROVIDERS = {
  OpenRouter: "https://openrouter.ai/api/v1",
  OpenAI: "https://api.openai.com/v1",
  "Ollama on this computer": "http://localhost:11434/v1",
  Other: "",
};
let hooks = {}; // start, refresh, follow and reset, from app.js
export const setupDialogs = (given) => (hooks = given);

/** Ask for the server token. `rejected` means one was just turned down. */
export function login(rejected) {
  modal(
    "Connect to Odin",
    `<form id="auth"><label>Server access token<input type="password" id="token" required autocomplete="current-password"></label><p>This is the ODIN_TOKEN set on the server, not your model provider's key.</p><button class="primary">Connect</button></form>`,
  );
  if (rejected)
    notify("That token was not accepted. Check for missing characters and try again.");
  $("token").focus();
  $("auth").onsubmit = (e) => {
    e.preventDefault();
    app.key = $("token").value.trim();
    memo.set("odin", app.key);
    closeModal();
    hooks.start();
  };
}

/** Choose the model for the browser edition. */
export function connect() {
  const { config, local } = app,
    now = config.provider,
    kind = now.kind;
  const option = (value, title, text) =>
    `<label class="pick"><input type="radio" name="kind" value="${value}" ${kind === value ? "checked" : ""}><span><b>${title}</b>${text}</span></label>`;
  const named =
    Object.entries(PROVIDERS).find(([, url]) => url === now.url)?.[0] ||
    (now.url ? "Other" : "OpenRouter");
  modal(
    "Connect a model",
    `<form id="link">` +
      (config.reconnect ? "<p>Enter your API key again to reconnect.</p>" : "") +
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
      `<label>API key<input id="secret" type="password" autocomplete="off" placeholder="Leave blank for a local model"></label>` +
      `<label>Model ID<input id="model" list="models" value="${esc(now.model || "")}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Type it, or list the models first"></label><datalist id="models"></datalist>` +
      `<button type="button" id="list">List models</button>` +
      `<label>Longest reply, in tokens<input id="reply" type="number" min="200" max="64000" step="100" value="${+now.maxTokens || 1600}"></label>` +
      `<p>${
        local.shared
          ? "The key is kept in memory only, because other sites share this address. You enter it again after a reload."
          : "The key stays in this tab. Closing the tab forgets it."
      } It goes only to the address above. One mission can make up to ${config.limit} requests.</p>` +
      `<p>Some providers turn away requests from web pages, OpenAI at times among them. If the test cannot reach yours, run Odin on your computer instead. The Guide shows how.</p></div>` +
      option("demo", "Scripted demo", "Three prepared missions. No key, no cost.") +
      `<button class="primary" id="go">Connect</button></form>`,
  );
  const chosen = () => document.querySelector("[name=kind]:checked")?.value;
  const sync = () => {
    const own = chosen() === "key";
    $("keys").hidden = !own;
    for (const id of ["url", "model", "reply"]) {
      $(id).required = own;
      $(id).disabled = !own;
    }
    $("go").textContent = own ? "Test and connect" : "Use this";
  };
  for (const r of all("[name=kind]")) r.onchange = sync;
  // Coming from the demo, start on the first real option.
  if (kind === "demo") document.querySelector("[name=kind]").checked = true;
  $("provider").onchange = () => ($("url").value = PROVIDERS[$("provider").value]);
  $("list").onclick = async () => {
    $("list").disabled = true;
    const found = await local.models({
      url: $("url").value.trim(),
      key: $("secret").value.trim(),
    });
    if (!$("list")) return;
    $("list").disabled = false;
    $("models").innerHTML = found.map((m) => `<option value="${esc(m)}">`).join("");
    notify(
      found.length
        ? `${found.length} models found. Start typing in Model ID to pick one.`
        : "This provider did not send a list. Type the model ID.",
    );
    $("model").focus();
  };
  sync();
  $("link").onsubmit = async (e) => {
    e.preventDefault();
    const next = { kind: chosen() };
    if (next.kind === "key") {
      Object.assign(next, {
        url: $("url").value.trim(),
        model: $("model").value.trim(),
        key: $("secret").value.trim(),
        maxTokens: +$("reply").value,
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
    await hooks.refresh();
    if (!app.run) hooks.reset();
  };
}

const RUN_STEPS = {
  "Mac or Linux":
    "git clone https://github.com/Twheeler1442/odin-network-.git\ncd odin-network-\npython3 start.py",
  Windows:
    "git clone https://github.com/Twheeler1442/odin-network-.git\ncd odin-network-\npy start.py",
};
export function guide() {
  const steps = [
    ["Pick a goal", "Type one, or choose a starter mission. Attach a CSV or a text file if it helps."],
    ["Pick a mode", "Swarm suits most goals. The list below says when to use the others."],
    ["Launch and watch", "The map lights up as agents work. Tap an agent to read what it wrote."],
    ["Read the result", "Output has the report and any charts. Telemetry shows who worked when."],
  ];
  const demo = app.config?.demo;
  modal(
    "How Odin works",
    `<ol class="steps">${steps.map(([b, t]) => `<li><b>${b}</b>${t}</li>`).join("")}</ol>` +
      `<button class="primary" id="try">${demo ? "Run the demo" : "Load a starter mission"}</button>` +
      `<h3>Build your own agent</h3><p>An agent is a name and a set of instructions. Start from a template or write your own, then launch it alone or put it on a team. Odin reads its instructions when he assigns work.</p>` +
      `<button id="first">Build an agent</button>` +
      `<h3>Modes</h3><dl>${Object.entries(MODES)
        .map(([m, t]) => `<dt>${m}</dt><dd>${t}</dd>`)
        .join("")}</dl>` +
      `<h3>Run it on your computer</h3><p>You need Python 3.11 or newer and Git. The last command sets everything up and opens the workspace.</p>` +
      Object.entries(RUN_STEPS)
        .map(
          ([os, code]) =>
            `<div class="snippet"><span>${os}</span><button type="button" data-copy="${esc(code)}">Copy</button><pre class="code" tabindex="0" aria-label="Commands for ${os}"><code>${esc(code)}</code></pre></div>`,
        )
        .join("") +
      `<p><a href="${REPO}#readme" target="_blank" rel="noopener noreferrer">Full setup guide and source on GitHub</a></p>`,
  );
  for (const b of all("[data-copy]")) b.onclick = () => copy(b.dataset.copy, b);
  $("first").onclick = () => app.config && build();
  $("try").onclick = () => {
    if (!app.config) return;
    closeModal();
    hooks.reset();
    if (demo) $("composer").requestSubmit();
    else pickScene(0);
  };
}

/** Save missions and agents to a file. A server backs its missions up itself. */
async function backUp() {
  const missions = app.local ? (await api("backup")).missions : [];
  download(
    "odin-backup.json",
    JSON.stringify({ odin: 1, agents: app.custom, missions }),
    "application/json",
  );
}
async function bringBack(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    data = null;
  }
  if (data?.odin !== 1) return notify("That is not an Odin backup file.");
  const agents = Object.entries(data.agents || {}).filter(
    ([name, role]) =>
      /^[A-Za-z]{1,16}$/.test(name) && typeof role === "string" && !saveAgent(name, role),
  );
  const { restored = 0 } = app.local
    ? await api("backup", "POST", { missions: data.missions })
    : {};
  await hooks.refresh();
  notify(`Restored ${restored} missions and ${agents.length} agents.`);
}

export function settings() {
  const { config, local } = app,
    model = esc(config.agents[0].model),
    count = Object.keys(app.custom).length;
  modal(
    "Settings",
    (local
      ? `<div class="card line"><span>Model: <b>${config.demo ? "Scripted demo" : model}</b></span><button id="switch">Change</button></div>`
      : `<p>Model: ${model}. Model routing and API keys are set on the server.${config.person ? ` Signed in as ${esc(config.person)}.` : ""}</p>`) +
      `<form id="limits"><label>Specialist limit (2 to 8)<input required type="number" min="2" max="8" id="width" value="${app.width}"></label>` +
      `<label>Time limit in seconds<input required type="number" min="15" max="900" id="seconds" value="${app.seconds}"></label>` +
      `<label>Standing instructions<textarea maxlength="2000" id="standing" placeholder="Rules for every mission, such as: answer in metric units">${esc(app.instructions)}</textarea></label>` +
      `<p>Every agent follows your standing instructions. These settings are saved in this browser. Each mission can make up to ${config.limit} model calls.</p>` +
      `<button class="primary">Save settings</button></form>` +
      `<h3>Your data</h3><p>${
        local
          ? "Missions and agents are saved in this browser only. A backup file has both."
          : "Missions are saved on the server and shared with everyone who can sign in. Your agents are saved in this browser."
      }</p>` +
      `<div class="row"><button id="save">${local ? "Back up" : "Back up agents"}</button><button id="load">Restore</button><input type="file" id="backup" accept=".json" hidden aria-label="Backup file">` +
      (local
        ? '<button id="erase">Erase everything here</button>'
        : (count ? '<button id="erase">Erase my agents</button>' : "") +
          '<button id="leave">Sign out</button>') +
      `</div>`,
  );
  if ($("switch")) $("switch").onclick = connect;
  $("limits").onsubmit = (e) => {
    e.preventDefault();
    app.width = +$("width").value;
    app.seconds = +$("seconds").value;
    app.instructions = $("standing").value.trim();
    const { width, seconds, instructions } = app;
    shelf.set("odin.settings", JSON.stringify({ width, seconds, instructions }));
    app.team = app.team.slice(0, width);
    context();
    closeModal();
  };
  $("save").onclick = backUp;
  $("load").onclick = () => $("backup").click();
  $("backup").onchange = () => $("backup").files[0] && bringBack($("backup").files[0]);
  if ($("leave"))
    $("leave").onclick = () => {
      for (const k of ["odin", "odin.last"]) memo.set(k);
      location.reload();
    };
  if ($("erase"))
    confirmed(
      $("erase"),
      local
        ? "Erase missions, agents and key?"
        : `Erase ${count} ${count === 1 ? "agent" : "agents"} for good?`,
      async () => {
        if (!local) {
          removeAgents(Object.keys(app.custom));
          return closeModal();
        }
        app.watching++;
        await local.erase();
        location.reload();
      },
    );
}

const PAGE = 100;
export async function history() {
  if (!app.config) return;
  let found = await api("runs"),
    term = "",
    timer;
  modal(
    "Mission history",
    found.length
      ? `<input id="find" type="search" placeholder="Search goals" aria-label="Search goals"><div id="past"></div>`
      : "<p>No saved missions yet.</p>",
  );
  if (!found.length) return;
  const load = (before) =>
    api(
      `runs?q=${encodeURIComponent(term)}${before ? "&before=" + before : ""}`,
    );
  const show = (more) => {
    $("past").innerHTML =
      found
        .map(
          (r) =>
            `<button class="card" data-run="${esc(r.id)}">${esc(r.goal.slice(0, 110))}<span>${new Date(r.created * 1000).toLocaleString()} · ${esc(r.mode)} · ${esc(word(r.status))}${r.by ? " · " + esc(r.by) : ""}</span></button>`,
        )
        .join("") + (more ? '<button id="older">Show older missions</button>' : "") ||
      "<p>No goal matches that.</p>";
    for (const b of all("[data-run]"))
      b.onclick = () => {
        app.parent = "";
        context();
        closeModal();
        hooks.follow(b.dataset.run);
      };
    if (more)
      $("older").onclick = async () => {
        const older = await load(found.at(-1).created);
        found = [...found, ...older];
        show(older.length === PAGE);
      };
  };
  $("find").oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      term = $("find").value.trim();
      const asked = term;
      const result = await load();
      if (asked !== term || !$("past")) return; // a newer search is on its way
      found = result;
      show(found.length === PAGE);
    }, 150);
  };
  show(found.length === PAGE);
}
