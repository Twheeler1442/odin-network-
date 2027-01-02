// The mission feed: steps as they happen, the report, and who worked when.
import { roster, saveAgent } from "./agents.js";
import { context, pickScene } from "./composer.js";
import { drawMap } from "./map.js";
import { api, app, inArtifact } from "./state.js";
import { $, all, confirmed, copy, download, icon, notify, put } from "./ui.js";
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

const TABS = ["activity", "report", "stats"];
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

let follow = () => {}, // show another mission and keep it up to date
  reset = () => {}; // back to an empty workspace

const summaryHtml = (e) => {
  const running = e.status === "running";
  return (
    `<i aria-hidden="true"></i><span><b>${esc(e.agent)}</b> ${esc(e.stage)}</span>` +
    `<time>${e.seconds != null ? e.seconds.toFixed(1) + " s" : running ? "working" : ""}</time>` +
    `<small>${["complete", "running"].includes(e.status) ? "" : `<em>${esc(word(e.status))}</em> `}${esc(excerpt(stepText(e)))}</small>`
  );
};
const bodyHtml = (e) =>
  (e.data?.bins
    ? histogram(e.data) + `<p>${esc(e.text)}</p>`
    : markdown(
        stepText(e) || (e.status === "running" ? "Working on it." : "No text."),
      )) + (e.truncated ? "<p><em>Cut short by the reply limit.</em></p>" : "");
export const stepHtml = (e) =>
  `<details class="step ${esc(e.status)}"><summary>${summaryHtml(e)}</summary><div class="md">${bodyHtml(e)}</div></details>`;

/** Update the list of steps in place. Open steps and keyboard focus stay put. */
function syncSteps(list, events) {
  events.forEach((e, i) => {
    let item = list.children[i];
    if (!item) {
      item = document.createElement("details");
      item.append(document.createElement("summary"), document.createElement("div"));
      item.lastChild.className = "md";
      list.append(item);
    }
    item.className = "step " + e.status;
    put(item.firstChild, summaryHtml(e));
    put(item.lastChild, bodyHtml(e));
  });
}

function standby(feed) {
  const { demo } = app.config;
  put(
    feed,
    app.tab === "activity"
      ? `<h3>${demo ? "See a mission run" : "Ready for a mission"}</h3><p>${
          demo
            ? "Agents in this demo read from a script, so nothing is sent anywhere. The simulation and the CSV summary are calculated for real."
            : "Describe a goal. Odin assembles a team, compares what they find and has the result challenged before you see it."
        }</p><div class="small space">STARTER MISSIONS</div>` +
          app.network.scenarios
            .map(
              (s, i) =>
                `<button class="card" data-scene="${i}"><div class="row">${icon(s.icon)}<strong>${esc(s.title)}</strong></div><span>${esc(s.goal)}</span></button>`,
            )
            .join("") +
          '<div class="small space">WORKFLOW</div><p>Dispatch → Parallel analysis → Challenge → Delivery</p>'
      : `<p>Launch a mission to see ${app.tab === "stats" ? "who worked when and what it used." : "the final report."}</p>`,
  );
  for (const b of all("[data-scene]", feed))
    b.onclick = () => pickScene(+b.dataset.scene);
}

/** The report, then every figure code worked out, each with a way to its step. */
function reportHtml(run) {
  const figures = run.events
    .map((e, i) => [e, i])
    .filter(([e]) => e.data)
    .map(
      ([e, i]) =>
        (e.data.bins ? histogram(e.data) : `<p>${esc(e.text)}</p>`) +
        `<p><button type="button" class="link" data-step="${i}">See how ${esc(e.agent)} got this</button></p>`,
    );
  return (
    `<div class="md">${
      run.answer
        ? markdown(run.answer)
        : `<p>${run.status === "running" ? "The report appears here when the agents finish." : "No final output."}</p>`
    }</div>` +
    (figures.length ? `<h3 class="space">Computed by code</h3>${figures.join("")}` : "")
  );
}

function renderFeed() {
  const feed = $("feed"),
    { run, tab } = app;
  if (!run) {
    feed.dataset.view = "";
    return standby(feed);
  }
  if (feed.dataset.view !== run.id + tab) {
    feed.dataset.view = run.id + tab;
    put(
      feed,
      `<div class="small">${run.demo ? "SCRIPTED DEMO · " : ""}${esc(run.mode.toUpperCase())}${run.by ? " · " + esc(run.by) : ""}</div>` +
        `<h3 class="goal">${esc(run.goal)}</h3><div id="alerts"></div><div id="view"></div>` +
        (run.profile && tab !== "stats"
          ? `<details><summary>CSV summary · ${run.profile.rows} rows</summary>${profileTable(run.profile)}</details>`
          : "") +
        `<!-- ${esc(run.id + tab)} -->`,
    );
  }
  put(
    $("alerts"),
    (run.error ? `<p class="error">${esc(run.error)}</p>` : "") +
      (run.truncated
        ? `<p class="error">This report was cut short by the reply limit. Raise it ${app.local ? "under Settings > Model" : "with ODIN_MAX_TOKENS"}, then press Retry.</p>`
        : ""),
  );
  if (tab === "activity") return syncSteps($("view"), run.events);
  put($("view"), tab === "report" ? reportHtml(run) : timeline(run));
  for (const b of all("[data-step]", feed))
    b.onclick = () => {
      select("activity");
      const step = $("view").children[b.dataset.step];
      step.open = true;
      step.firstChild.focus();
      step.scrollIntoView({ block: "nearest" });
    };
}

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

/** Put an earlier mission's goal and team back in the composer. */
function reuse(run) {
  const refused = [],
    used = new Set([...run.team, ...run.events.map((e) => e.agent)]);
  // Bring back only agents this mission used, and never replace a newer version.
  for (const a of used)
    if (run.custom?.[a] && !app.custom[a] && saveAgent(a, run.custom[a]))
      refused.push(a);
  const known = roster().filter((a) => !a.past).map((a) => a.name);
  $("goal").value = run.goal;
  $("mode").value = run.mode;
  app.team = run.team.filter((a) => known.includes(a));
  if (run.mode === "Solo") app.solo = known.includes(run.solo) ? run.solo : "Odin";
  app.width = Math.max(app.width, app.team.length);
  context();
  drawMap();
  $("goal").focus();
  if (refused.length)
    notify(`${refused.join(", ")} did not fit. Remove an agent to make room.`);
  else if (run.profile)
    notify("The CSV is not attached. Attach it again, or use Retry to reuse its summary.");
}

function renderActions() {
  const box = $("actions"),
    { run, tab, config } = app,
    view = run ? [run.id, run.status, tab, config.demo].join() : "";
  if (box.dataset.view === view) return;
  box.dataset.view = view;
  box.innerHTML = "";
  if (!run) return;
  if (run.status === "running") {
    action("Stop mission", async () => {
      await api(`runs/${run.id}/stop`, "POST", {});
      if (app.run?.id === run.id) follow(run.id);
    });
    return;
  }
  if (tab === "report" && run.answer) {
    action("Copy report", (b) => copy(run.answer, b));
    const blocks = inArtifact()
      ? []
      : [...run.answer.matchAll(/```([\w+#-]*)\n([\s\S]*?)```/g)];
    blocks.forEach(([, lang, code], i) => {
      const ext = EXTENSIONS[lang.toLowerCase()] || "txt";
      action(blocks.length > 1 ? `Save code ${i + 1} (.${ext})` : "Save ." + ext, () =>
        download(`odin-output${blocks.length > 1 ? "-" + (i + 1) : ""}.${ext}`, code),
      );
    });
  }
  if (run.answer && !run.demo && !config.demo)
    action("Follow up", () => {
      app.parent = run.id;
      context();
      $("goal").focus();
    });
  if (run.demo || !config.demo)
    action("Retry", async () => {
      const next = await api(`runs/${run.id}/retry`, "POST", {});
      app.run = next;
      select("activity");
      follow(next.id);
    });
  if (!config.demo) action("Reuse goal", () => reuse(run));
  if (inArtifact()) action("Copy everything", (b) => copy(asMarkdown(run), b));
  else
    action("Export", () =>
      download(`odin-${run.id}.md`, asMarkdown(run), "text/markdown"),
    );
  confirmed(action("Delete"), "Delete for good?", async () => {
    await api("runs/" + run.id, "DELETE");
    reset();
  });
}

/** Say in words what just finished, for people who cannot see the map. */
function announce(run) {
  const done = run?.events.filter((e) => e.status !== "running") || [],
    last = done.at(-1);
  put(
    $("announce"),
    run?.status === "running"
      ? last
        ? esc(`${last.agent}, ${last.stage}: ${word(last.status)}`)
        : "Mission started"
      : run
        ? `Mission ${esc(word(run.status))}`
        : "",
  );
}

export function render() {
  const { run } = app;
  drawMap();
  $("status").textContent = run ? word(run.status) : "Standby";
  $("status").dataset.state = run?.status || "";
  document.title =
    (run?.status === "running" ? "Working · " : "") + "Odin Network";
  announce(run);
  renderFeed();
  renderActions();
}

export function select(tab) {
  if (!app.config) return;
  app.tab = tab;
  for (const id of TABS) {
    $(id).classList.toggle("current", tab === id);
    $(id).setAttribute("aria-pressed", tab === id);
  }
  render();
  $("feed").scrollTop = 0;
}

// Hover, touch or focus on a chart mark puts its value in the caption.
function readout(e) {
  const mark = e.target.closest?.("[data-tip]"),
    figure = (mark || e.target).closest?.("figure"),
    line = figure?.querySelector(".readout");
  if (line) line.textContent = mark ? mark.dataset.tip : line.dataset.rest;
}

export function setupFeed(onFollow, onReset) {
  follow = onFollow;
  reset = onReset;
  for (const id of TABS) $(id).onclick = () => select(id);
  for (const type of ["pointerover", "pointerdown"])
    document.addEventListener(type, readout);
}
