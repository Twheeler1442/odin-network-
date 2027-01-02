// The composer: goal, attachment, mode, and what a launch will cost.
import { crew } from "./agents.js";
import { select } from "./feed.js";
import { api, app, memo, MODES } from "./state.js";
import { $, all, icon, notify, readText } from "./ui.js";
import { esc } from "./view.js";

const DRAFT = "odin.draft";
let follow = () => {};

/** About how many model calls a launch will make, without retries. */
export function estimate() {
  const mode = $("mode").value,
    tools = app.network.tools;
  if (mode === "Solo") return 1 + (app.solo in tools);
  const size = app.team.length || Math.min(4, app.width),
    // On an auto team, Omnis is picked often enough to count his extra call.
    extra = app.team.length ? app.team.filter((a) => a in tools).length : 1;
  return size + extra + 3 + { Swarm: 0, Council: size, Adversarial: 1 }[mode];
}

/** Redraw everything around the goal: team, attachment, cost. */
export function context() {
  const mode = $("mode").value,
    { team, config } = app;
  $("team").innerHTML =
    icon("tune") +
    `<span>${mode === "Solo" ? esc(app.solo) : team.length ? team.length + " selected" : "Auto team"}</span>`;
  $("mode").title = MODES[mode];
  $("context").innerHTML =
    (app.parent
      ? '<button type="button" id="detach">Follows the last mission ×</button>'
      : "") +
    (app.attached
      ? `<button type="button" id="remove">${esc(app.attached.name.slice(0, 32))} ×</button>`
      : "");
  if ($("detach"))
    $("detach").onclick = () => {
      app.parent = "";
      context();
    };
  if ($("remove")) $("remove").onclick = () => attach(null);
  for (const b of all("[data-scene]", $("scenes")))
    b.setAttribute("aria-pressed", !!config?.demo && +b.dataset.scene === app.scene);
  if (config && !config.demo) {
    const calls = estimate();
    $("cost").textContent =
      `${team.length || mode === "Solo" ? "Makes" : "Makes about"} ${calls} model ${calls === 1 ? "call" : "calls"}. ` +
      "Goals, text and CSV summaries go to your model provider.";
  }
}

function attach(file) {
  app.attached = file;
  $("file").value = "";
  context();
}

/** Fill the composer from a starter mission, with its sample file if it has one. */
export function pickScene(i) {
  const s = app.network.scenarios[i];
  app.scene = i;
  $("goal").value = s.goal;
  app.attached =
    s.csv && !app.config.demo ? new File([s.csv], s.file, { type: "text/csv" }) : null;
  context();
  $("goal").focus({ preventScroll: true });
}

/** An empty goal box, or the starter goal in the demo. */
export function clearComposer() {
  const lost = app.config?.demo ? "" : $("goal").value.trim();
  Object.assign(app, { parent: "", attached: null });
  $("file").value = "";
  $("goal").value = app.config?.demo ? app.network.scenarios[app.scene].goal : "";
  memo.set(DRAFT);
  context();
  if (lost)
    notify("Goal cleared.", () => {
      $("goal").value = lost;
      memo.set(DRAFT, lost);
      $("goal").focus();
    });
}

/** Switch the composer between the demo's fixed goals and your own. */
export function setComposer(demo) {
  const goal = $("goal");
  if (demo) goal.value = app.network.scenarios[app.scene].goal;
  else if (goal.readOnly || !goal.value) goal.value = memo.get(DRAFT) || "";
  goal.readOnly = demo;
  $("attach").hidden = demo;
  $("launch").innerHTML =
    icon("arrow") + `<span>${demo ? "Run demo" : 'Launch<span class="wide"> mission</span>'}</span>`;
}

const demoOnly = () =>
  "The demo runs prepared missions. " +
  (app.local
    ? "Connect a model to run your own."
    : "Set ODIN_MODEL on the server to run your own.");

async function launch() {
  let csv = "",
    notes = "";
  const { attached, config } = app,
    mode = $("mode").value;
  if (attached) {
    if (attached.size > 1000000) throw Error("The file limit is 1 MB.");
    if (/\.(csv|tsv)$/i.test(attached.name)) csv = await readText(attached);
    else if (/\.(txt|md)$/i.test(attached.name)) notes = await readText(attached);
    else throw Error("Attach a CSV, TSV, TXT or Markdown file.");
  }
  const run = await api("runs", "POST", {
    goal: $("goal").value.trim(),
    mode,
    solo: app.solo,
    width: app.width,
    team: mode === "Solo" ? [] : app.team,
    custom: crew(mode),
    instructions: app.instructions,
    seconds: app.seconds,
    notes,
    csv,
    parent: app.parent,
    scenario: config.demo ? app.network.scenarios[app.scene].id : "",
  });
  app.run = run;
  Object.assign(app, { parent: "", attached: null });
  $("file").value = "";
  if (!config.demo) $("goal").value = "";
  memo.set(DRAFT);
  context();
  select("activity");
  follow(run.id);
  if (innerWidth <= 960) $("status").scrollIntoView({ behavior: "smooth" });
}

export function setupComposer(onFollow) {
  follow = onFollow;
  $("mode").onchange = context;
  $("file").onchange = () => {
    const file = $("file").files[0];
    if (file) app.attached = file;
    context();
  };
  $("attach").onclick = () => $("file").click();
  $("composer").ondragover = (e) => e.preventDefault();
  $("composer").ondrop = (e) => {
    e.preventDefault();
    if (app.config?.demo) return notify(demoOnly());
    if (e.dataTransfer.files[0]) attach(e.dataTransfer.files[0]);
  };
  $("goal").oninput = () => memo.set(DRAFT, $("goal").value);
  $("goal").onkeydown = (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey))
      return $("composer").requestSubmit();
    if ($("goal").readOnly && e.key.length === 1 && !e.metaKey && !e.ctrlKey)
      notify(demoOnly());
  };
  $("composer").onsubmit = async (e) => {
    e.preventDefault();
    if (!app.config || $("launch").disabled) return;
    $("launch").disabled = true;
    try {
      await launch();
    } catch (error) {
      notify(error.message);
    } finally {
      $("launch").disabled = false;
    }
  };
}
