"use strict";
const $ = (id) => document.getElementById(id);
const paths = {
  network: "M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5M12 12v10",
  users:
    "M4 21v-3q0-5 6-5t6 5v3M10 3a4 4 0 1 0 .01 0M16 4q6 3 0 7M18 14q4 1 3 7",
  clock: "M3 11a9 9 0 1 1 2 7M3 5v6h5M12 7v6l4 2",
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
  '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' +
  (paths[n] || paths.network) +
  '"/></svg>';
document
  .querySelectorAll("[data-icon]")
  .forEach((b) => b.insertAdjacentHTML("afterbegin", icon(b.dataset.icon)));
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
const esc = (x) =>
  String(x)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
let config,
  run,
  tab = "activity",
  zoom = 1,
  timer,
  parent = "",
  team = [],
  solo = "Odin",
  width = 4,
  seconds = 240,
  custom = {},
  notes = "",
  key = sessionStorage.odin || "",
  generation = 0;
const examples = [
  [
    "Midas",
    "Test a business idea",
    "Stress-test a 30-day pilot with $2,000 overhead and $40 contribution per order. Demand ranges from 20 to 100 orders, most likely 60. Estimate the probability of at least 50 orders.",
  ],
  [
    "Apollo",
    "Design a software product",
    "Design an offline-first inventory app for a repair shop. Include schema, sync risks and acceptance tests.",
  ],
  [
    "Omnis",
    "Explore a dataset",
    "Profile the attached CSV, explain missing data, identify meaningful metrics and propose a validation plan.",
  ],
];
function notify(message) {
  if ($("dialog").open) {
    $("panel").prepend(
      Object.assign(document.createElement("p"), { textContent: message }),
    );
    return;
  }
  $("toast").textContent = message;
  $("toast").hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => ($("toast").hidden = true), 4500);
}
async function api(path, method = "GET", body) {
  const r = await fetch("/api/" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + key,
    },
    body: JSON.stringify(body),
  });
  if (r.status === 401) {
    login();
    throw Error("Enter your access token");
  }
  const data = await r.json();
  if (!r.ok) throw Error(data.detail || "Server unavailable");
  return data;
}
window.addEventListener("unhandledrejection", (e) => notify(e.reason.message));
function modal(title, html) {
  $("title").textContent = title;
  $("panel").innerHTML = html;
  $("dialog").showModal();
}
const closeModal = () => $("dialog").close();
$("close").onclick = closeModal;
function login() {
  modal(
    "Connect to Odin",
    '<form id="auth"><label>Server access token<input type="password" id="token" required autocomplete="current-password"></label><button class="primary">Connect</button></form>',
  );
  $("auth").onsubmit = (e) => {
    e.preventDefault();
    key = sessionStorage.odin = $("token").value;
    closeModal();
    init();
  };
}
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
  const active = run?.status === "running";
  const states = {};
  for (const e of run?.events || []) states[e.agent] = e.status;
  const nodes = roster().filter(
    (a, i) => i < 9 || states[a.name] || team.includes(a.name),
  );
  const n = nodes.length - 1,
    cx = w / 2,
    cy = h / 2 - 9,
    rx = Math.min(w * 0.39, h * 0.74) * zoom,
    ry = Math.min(h * 0.354, rx * 0.96) * zoom;
  let svg = '<svg viewBox="0 0 ' + w + " " + h + '">',
    html = "";
  for (const scale of [0.45, 0.73, 1, 1.2]) {
    svg +=
      '<ellipse cx="' +
      cx +
      '" cy="' +
      cy +
      '" rx="' +
      rx * scale +
      '" ry="' +
      ry * scale +
      '" stroke="#9387da" opacity=".18" stroke-dasharray="' +
      (scale === 1 ? "0" : "3 6") +
      '"/>';
  }
  nodes.forEach(({ name, label }, i) => {
    const angle = ((i - 1) * Math.PI * 2) / n;
    const x = cx + (i ? rx * Math.sin(angle) : 0),
      y = cy - (i ? ry * Math.cos(angle) : 0);
    const c = colors[i % 9],
      busy = active && states[name] === "running";
    if (i) {
      const d = "M" + cx + " " + cy + " L" + x + " " + y;
      svg +=
        '<path stroke="' +
        c +
        '" opacity="' +
        (busy ? 1 : 0.32) +
        '" d="' +
        d +
        '"/>';
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
        svg +=
          '<circle r="' +
          (busy ? 3 : 1.7) +
          '" fill="' +
          c +
          '" stroke="none"><animateMotion path="' +
          d +
          '" dur="' +
          (busy ? 1 : 5 + (i % 3)) +
          's" begin="-' +
          i * 1.4 +
          's" repeatCount="indefinite"/></circle>';
    }
    html +=
      '<button data-name="' +
      esc(name) +
      '" class="node ' +
      (i ? "" : "core ") +
      (busy ? "busy" : states[name] === "complete" ? "done" : "") +
      '" style="left:' +
      x +
      "px;top:" +
      y +
      "px;--c:" +
      c +
      '"><i>' +
      icon(name) +
      "</i><b>" +
      esc(name) +
      "</b><small>" +
      label +
      "</small></button>";
  });
  g.innerHTML = svg + "</svg>" + html;
  g.querySelectorAll("button").forEach(
    (b) => (b.onclick = () => agentInfo(b.dataset.name)),
  );
  $("legend").textContent =
    nodes.length +
    " agents · " +
    (active
      ? Object.values(states).filter((s) => s === "running").length + " active"
      : "Ready");
}
new ResizeObserver(draw).observe($("graph"));
for (const [id, delta] of [
  ["minus", -0.1],
  ["plus", 0.1],
  ["reset", 0],
]) {
  $(id).onclick = () => {
    zoom = delta ? Math.max(0.7, Math.min(1.14, zoom + delta)) : 1;
    draw();
  };
}
function agentInfo(name) {
  const a = roster().find((x) => x.name === name);
  modal(
    name + " / " + a.label,
    "<p>" +
      esc(a.role) +
      "</p><p>Model · " +
      esc(a.model || "Default") +
      '</p><button id="direct" class="primary">Assign solo mission</button>' +
      events((run?.events || []).filter((e) => e.agent === name)),
  );
  $("direct").onclick = () => {
    solo = name;
    if (!a.model) custom[name] = a.role;
    $("mode").value = "Solo";
    context();
    closeModal();
    $("goal").focus();
  };
}
$("agents").onclick = () => {
  modal(
    "Agent directory",
    '<button id="create">+ Create specialist</button>' +
      roster()
        .map(
          (a) =>
            '<button class="card" data-agent="' +
            esc(a.name) +
            '"><div class="row">' +
            icon(a.name) +
            "<strong>" +
            esc(a.name) +
            "</strong> · " +
            a.label +
            "</div><span>" +
            esc(a.role) +
            "</span></button>",
        )
        .join(""),
  );
  document
    .querySelectorAll("[data-agent]")
    .forEach((b) => (b.onclick = () => agentInfo(b.dataset.agent)));
  $("create").onclick = () => {
    modal(
      "New specialist",
      '<form id="add"><label>Name<input required id="name" pattern="[A-Za-z]{1,16}"></label><label>Instructions<textarea required maxlength="600" id="role"></textarea></label><p>Saved to this session and missions using this roster.</p><button class="primary">Create agent</button></form>',
    );
    $("add").onsubmit = (e) => {
      e.preventDefault();
      const name = $("name").value;
      if (
        roster().some((a) => a.name.toLowerCase() === name.toLowerCase()) ||
        Object.keys(custom).length >= 8 ||
        name in Object.prototype
      )
        return notify("Use a unique name. Limit 8 specialists.");
      custom[name] = $("role").value;
      sessionStorage.roster = JSON.stringify(custom);
      closeModal();
      $("team").click();
    };
  };
};
$("settings").onclick = () => {
  modal(
    "Execution settings",
    "<p>" +
      esc(config.agents[0].model) +
      " · " +
      config.limit +
      ' calls maximum per mission</p><form id="limits"><label>Specialist limit (2–8)<input required type="number" min="2" max="8" id="width" value="' +
      width +
      '"></label><label>Time limit in seconds<input required type="number" min="15" max="900" id="seconds" value="' +
      seconds +
      '"></label><label>Standing instructions<textarea maxlength="5000" id="notes">' +
      esc(notes) +
      '</textarea></label><p>Applies to this tab. Model routing and API keys are set on the server. Reports and file summaries are stored in the shared workspace.</p><div class="row"><button class="primary">Save settings</button><button type="button" id="logout">Clear session</button></div></form>',
  );
  $("limits").onsubmit = (e) => {
    e.preventDefault();
    width = +$("width").value;
    seconds = +$("seconds").value;
    notes = $("notes").value;
    team = team.slice(0, width);
    context();
    closeModal();
  };
  $("logout").onclick = () => {
    sessionStorage.clear();
    location.reload();
  };
};
$("team").onclick = () => {
  const single = $("mode").value === "Solo";
  const agents = roster().filter(
    (a) =>
      (single || !["Odin", "Nemesis"].includes(a.name)) &&
      (a.model || custom[a.name]),
  );
  modal(
    "Mission team",
    "<p>" +
      (single
        ? "Choose one agent."
        : "Choose up to " +
          width +
          " specialists. Leave blank for automatic dispatch.") +
      "</p>" +
      agents
        .map(
          (a) =>
            '<label><input name="staff" type="' +
            (single ? "radio" : "checkbox") +
            '" value="' +
            esc(a.name) +
            '" ' +
            ((single ? solo === a.name : team.includes(a.name))
              ? "checked"
              : "") +
            "> " +
            esc(a.name) +
            " · " +
            a.label +
            "</label>",
        )
        .join("") +
      '<button class="primary" id="apply">Apply</button>',
  );
  $("apply").onclick = () => {
    const selection = [
      ...document.querySelectorAll("[name=staff]:checked"),
    ].map((i) => i.value);
    if (selection.length > width)
      return notify("Increase the specialist limit first.");
    if (single) solo = selection[0] || "Odin";
    else team = selection;
    context();
    closeModal();
    draw();
  };
};
function context() {
  $("team").innerHTML =
    icon("tune") +
    ($("mode").value === "Solo"
      ? esc(solo)
      : team.length
        ? team.length + " selected"
        : "Auto team");
  $("context").innerHTML =
    (parent
      ? '<button type="button" id="detach">Prior mission ×</button>'
      : "") +
    ($("file").files.length
      ? '<button type="button" id="remove">' +
        esc($("file").files[0].name.slice(0, 32)) +
        " ×</button>"
      : "");
  if ($("detach"))
    $("detach").onclick = () => {
      parent = "";
      context();
    };
  if ($("remove"))
    $("remove").onclick = () => {
      $("file").value = "";
      context();
    };
}
$("mode").onchange = context;
$("file").onchange = context;
$("attach").onclick = () => $("file").click();
function events(items) {
  return items
    .map(
      (e, i) =>
        '<details data-event="' +
        i +
        '"><summary>' +
        esc(e.agent) +
        " · " +
        esc(e.stage) +
        '</summary><div class="small">' +
        new Date(e.at * 1000).toLocaleTimeString() +
        " · " +
        e.status +
        " " +
        (e.seconds || "") +
        "</div><pre>" +
        esc(e.text || "Started") +
        "</pre></details>",
    )
    .join("");
}
function render() {
  draw();
  const feed = $("feed");
  const opened = [...feed.querySelectorAll("details[open]")].map(
    (x) => x.dataset.event,
  );
  $("status").textContent = run?.status || "Standby";
  $("actions").innerHTML = "";
  if (!run) {
    feed.innerHTML =
      tab === "activity"
        ? "<h3>Ready for a mission</h3><p>" +
          (config.demo
            ? "Preview the pilot scenario with scripted agents and a live simulation."
            : "Describe a goal and Odin will assemble a team, compare findings and review the result.") +
          '</p><div class="small space">STARTER MISSIONS</div>' +
          examples
            .slice(0, config.demo ? 1 : 3)
            .map(
              ([a, title, t], i) =>
                '<button class="card" data-example="' +
                i +
                '"><div class="row">' +
                icon(a) +
                "<strong>" +
                title +
                "</strong></div><span>" +
                t +
                "</span></button>",
            )
            .join("") +
          '<div class="small space">WORKFLOW</div><p>Dispatch → Parallel analysis → Challenge → Delivery</p>'
        : "<p>Launch a mission to see " +
          (tab === "stats"
            ? "usage and execution times."
            : "the final deliverable.") +
          "</p>";
    feed.querySelectorAll("button").forEach(
      (b) =>
        (b.onclick = () => {
          $("goal").value = examples[b.dataset.example][2];
          $("goal").focus();
        }),
    );
    return;
  }
  let html =
    '<div class="small">' +
    (run.demo ? "SCRIPTED PREVIEW · " : "") +
    run.mode.toUpperCase() +
    "</div><h3>" +
    esc(run.goal) +
    "</h3>";
  if (run.error) html += "<p>" + esc(run.error) + "</p>";
  if (tab === "activity") html += events(run.events);
  if (tab === "report")
    html += "<pre>" + esc(run.answer || "No final output yet.") + "</pre>";
  if (tab === "stats") {
    html +=
      '<div class="card">' +
      run.calls +
      " model calls · " +
      run.tokens +
      " reported tokens</div>";
    for (const e of run.events.filter((e) => e.model))
      html +=
        "<p>" +
        esc(e.agent) +
        " · " +
        esc(e.stage) +
        " · " +
        e.seconds +
        " s<br>" +
        esc(e.model) +
        "</p>";
  }
  if (tab === "report" && run.answer) {
    for (const match of run.answer.matchAll(
      /```([a-z0-9+#-]*)\n([\s\S]*?)```/gi,
    )) {
      const ext =
        {
          python: "py",
          javascript: "js",
          typescript: "ts",
          html: "html",
          css: "css",
          json: "json",
          sql: "sql",
          bash: "sh",
        }[match[1]] || "txt";
      action("Save ." + ext, () => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(
          new Blob([match[2]], { type: "text/plain" }),
        );
        a.download = "odin-output." + ext;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      });
    }
  }
  if (run.profile)
    html +=
      '<details data-event="csv"><summary>CSV profile · ' +
      run.profile.rows +
      " rows</summary><pre>" +
      esc(JSON.stringify(run.profile, null, 2)) +
      "</pre></details>";
  feed.innerHTML = html;
  feed
    .querySelectorAll("details")
    .forEach((d) => (d.open = opened.includes(d.dataset.event)));
  function action(label, fn) {
    const b = document.createElement("button");
    b.textContent = label;
    b.onclick = fn;
    $("actions").append(b);
  }
  if (run.status === "running")
    action("Stop mission", async () => {
      const id = run.id;
      await api("runs/" + id + "/stop", "POST", {});
      if (run?.id === id) watch(id);
    });
  else {
    if (run.answer && !run.demo && !config.demo)
      action("Follow up", () => {
        parent = run.id;
        context();
        $("goal").focus();
      });
    if (!config.demo)
      action("Reuse goal", () => {
        $("goal").value = run.goal;
        $("mode").value = run.mode;
        context();
        $("goal").focus();
      });
    action("Export", () => {
      const content =
        "# " +
        run.goal +
        "\n\n" +
        (run.demo ? "Scripted demonstration\n\n" : "") +
        (run.answer || run.status) +
        "\n\n" +
        run.events
          .filter((e) => e.text)
          .map((e) => "## " + e.agent + " / " + e.stage + "\n\n" + e.text)
          .join("\n\n") +
        "\n\n" +
        JSON.stringify(run.profile || {}, null, 2);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([content], { type: "text/markdown" }),
      );
      a.download = "odin-" + run.id + ".md";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    action("Delete", async () => {
      if (confirm("Delete this mission from the shared workspace?")) {
        await api("runs/" + run.id, "DELETE");
        $("fresh").click();
      }
    });
  }
}
function select(t) {
  if (!config) return;
  tab = t;
  for (const id of ["activity", "report", "stats"])
    $(id).classList.toggle("current", t === id);
  render();
}
for (const t of ["activity", "report", "stats"]) $(t).onclick = () => select(t);
async function watch(id) {
  const ticket = ++generation;
  sessionStorage.last = id;
  let last = -1;
  while (ticket === generation) {
    const state = await api("runs/" + id);
    if (ticket !== generation) return;
    run = state;
    if (last !== run.events.length || run.status !== "running") render();
    if (run.status !== "running") break;
    last = run.events.length;
    await new Promise((r) => setTimeout(r, 750));
  }
}
$("history").onclick = async () => {
  const history = await api("runs");
  modal(
    "Mission history",
    history
      .map(
        (r) =>
          '<button class="card" data-run="' +
          r.id +
          '">' +
          esc(r.goal.slice(0, 110)) +
          "<span>" +
          new Date(r.created * 1000).toLocaleString() +
          " · " +
          r.status +
          "</span></button>",
      )
      .join("") || "<p>No saved missions yet.</p>",
  );
  document.querySelectorAll("[data-run]").forEach(
    (b) =>
      (b.onclick = () => {
        parent = "";
        context();
        closeModal();
        select("activity");
        watch(b.dataset.run);
      }),
  );
};
$("home").onclick = () => $("goal").focus();
$("fresh").onclick = () => {
  generation++;
  delete sessionStorage.last;
  run = null;
  parent = "";
  $("goal").value = config?.demo ? examples[0][2] : "";
  $("file").value = "";
  context();
  select("activity");
  $("goal").focus();
};
$("goal").onkeydown = (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey))
    $("composer").requestSubmit();
};
$("composer").onsubmit = async (e) => {
  e.preventDefault();
  if (!config || $("launch").disabled) return;
  $("launch").disabled = true;
  try {
    const file = $("file").files[0];
    let csv = "",
      goal = $("goal").value.trim(),
      instructions = notes;
    if (file) {
      if (file.size > 1000000) throw Error("File limit is 1 MB.");
      if (/\.csv$/i.test(file.name)) csv = await file.text();
      else if (/\.(txt|md)$/i.test(file.name))
        instructions += "\n" + (await file.text());
      else throw Error("Attach CSV, TXT or Markdown.");
    }
    if (instructions.length > 5000)
      throw Error("Text plus instructions must fit 5,000 characters.");
    if (config.demo) goal = examples[0][2];
    const state = await api("runs", "POST", {
      goal,
      mode: $("mode").value,
      width,
      team,
      custom,
      solo,
      seconds,
      notes: instructions,
      csv,
      parent,
    });
    run = state;
    parent = "";
    $("file").value = "";
    $("goal").value = config?.demo ? examples[0][2] : "";
    context();
    select("activity");
    watch(run.id);
    if (innerWidth <= 960) $("status").scrollIntoView({ behavior: "smooth" });
  } finally {
    $("launch").disabled = false;
  }
};
async function init() {
  try {
    config = await api("config");
  } catch (error) {
    if ($("dialog").open) return;
    throw error;
  }
  custom = JSON.parse(sessionStorage.roster || "{}");
  $("connection").textContent = config.demo ? "Demo mode" : "Connected";
  $("connection").classList.toggle("sample", config.demo);
  $("foot").textContent = config.demo
    ? "Scripted pilot preview · Configure ODIN_MODEL for live AI"
    : "Ctrl / ⌘ + Enter to launch · CSV summaries and text go to configured models";
  if (config.demo) {
    $("goal").value = examples[0][2];
    $("goal").readOnly = true;
    $("goal").required = false;
    $("launch").innerHTML = icon("arrow") + "Run preview";
  }
  context();
  render();
  if (sessionStorage.last) await watch(sessionStorage.last);
}
init();
