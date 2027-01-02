// Your agents: the library, the builder, each agent's card and the team picker.
import { context } from "./composer.js";
import { stepHtml } from "./feed.js";
import { drawMap } from "./map.js";
import { app, shelf } from "./state.js";
import { $, all, closeModal, confirmed, copy, icon, modal, notify } from "./ui.js";
import { esc } from "./view.js";

const MOST = 8;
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

/** Everyone who can be shown: built-in, yours, then agents only this mission had. */
export function roster() {
  const own = (agents, label, past) =>
    Object.entries(agents).map(([name, role]) => ({ name, role, label, own: true, past }));
  const past = Object.entries(app.run?.custom || {}).filter(([n]) => !app.custom[n]);
  return [
    ...app.config.agents,
    ...own(app.custom, "Specialist"),
    ...own(Object.fromEntries(past), "From this mission", true),
  ];
}

/**
 * The only way an agent gets saved, so the limit and the name rules hold everywhere.
 * Returns why it was refused, or nothing.
 */
export function saveAgent(name, role, replace = false) {
  if (!role.trim() || [...role].length > 600)
    return "Write instructions of up to 600 characters.";
  const taken = [...app.config.agents.map((a) => a.name), ...Object.keys(app.custom)];
  if (!replace) {
    if (
      taken.some((n) => n.toLowerCase() === name.toLowerCase()) ||
      app.network.reserved.includes(name.toLowerCase())
    )
      return "That name is taken. Pick another.";
    if (Object.keys(app.custom).length >= MOST)
      return `You have ${MOST} agents, which is the limit. Remove one first.`;
  }
  app.custom[name] = role;
  shelf.set("odin.agents", JSON.stringify(app.custom));
}
export function removeAgents(names) {
  for (const name of names) {
    delete app.custom[name];
    app.team = app.team.filter((n) => n !== name);
    if (app.solo === name) app.solo = "Odin";
  }
  shelf.set(
    "odin.agents",
    Object.keys(app.custom).length ? JSON.stringify(app.custom) : null,
  );
  context();
  drawMap();
}

/** The agents a mission could use. The rest of your library stays here. */
export function crew(mode) {
  const names =
    mode === "Solo" ? [app.solo] : app.team.length ? app.team : Object.keys(app.custom);
  return Object.fromEntries(
    names.filter((n) => app.custom[n]).map((n) => [n, app.custom[n]]),
  );
}

/** One agent's card: what it does, what it did, and ways to launch it. */
export function agentInfo(name) {
  const a = roster().find((x) => x.name === name);
  if (!a) return;
  const work = (app.run?.events || []).filter((e) => e.agent === name),
    worker = !["Odin", "Nemesis"].includes(name),
    mine = a.own && !a.past,
    used = app.run?.custom?.[name];
  modal(
    `${name} / ${a.label}`,
    `<p id="brief">${esc(a.role)}</p><p>Model: ${esc(a.model || "Default")}</p>` +
      `<div class="row"><button id="direct" class="primary">Launch alone</button>` +
      (worker ? '<button id="join">Add to a team</button>' : "") +
      `</div>` +
      (mine
        ? '<div class="row minor"><button id="revise">Edit</button><button id="entry">Copy as JSON</button><button id="retire">Remove</button></div>'
        : "") +
      (a.past
        ? "<p>This agent came with the mission on screen. Launching it saves it to your agents again.</p>"
        : "") +
      (mine && used && used !== a.role
        ? `<details><summary>The mission on screen used an earlier version</summary><p>${esc(used)}</p></details>`
        : "") +
      (a.own && app.config.demo
        ? "<p>The demo has no script for agents you build. Connect a model to hear from this one.</p>"
        : "") +
      (work.length ? "<h3>In this mission</h3>" + work.map(stepHtml).join("") : ""),
  );
  /** Keep an agent that came with an older mission, so it can be used again. */
  const adopted = () => {
    const problem = a.past && saveAgent(name, a.role);
    if (problem) notify(problem);
    return !problem;
  };
  $("direct").onclick = () => {
    if (!adopted()) return;
    app.solo = name;
    $("mode").value = "Solo";
    context();
    closeModal();
    $("goal").focus();
  };
  if (worker)
    $("join").onclick = () => {
      if (!adopted()) return;
      if ($("mode").value === "Solo") $("mode").value = "Swarm";
      if (!app.team.includes(name)) app.team = [...app.team, name].slice(-app.width);
      context();
      pickTeam();
    };
  if (!mine) return;
  $("revise").onclick = () => build(name);
  // The same shape network.json uses, for making an agent permanent.
  $("entry").onclick = () =>
    copy(
      JSON.stringify({ name, label: "Specialist", role: app.custom[name] }, null, 2),
      $("entry"),
    );
  confirmed($("retire"), "Remove for good?", () => {
    removeAgents([name]);
    closeModal();
  });
}

/** Form for a new agent, or for editing one you built. */
export function build(name = "") {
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
      `<label>Instructions<textarea required maxlength="600" id="role" rows="6" placeholder="Check every plan for accessibility. List each barrier, who it blocks and the simplest fix. Skip anything you cannot tie to the goal.">${esc(app.custom[name] || "")}</textarea></label>` +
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
    const title = $("name").value,
      role = $("role").value.trim();
    const problem = saveAgent(title, role, !!name);
    if (problem) return notify(problem);
    drawMap();
    agentInfo(title);
  };
}

export function directory() {
  if (!app.config) return;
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
  for (const b of all("[data-agent]")) b.onclick = () => agentInfo(b.dataset.agent);
  $("create").onclick = () => build();
}

export function pickTeam() {
  if (!app.config) return;
  const single = $("mode").value === "Solo";
  const agents = roster()
    .filter((a) => !a.past && (single || !["Odin", "Nemesis"].includes(a.name)))
    .sort((a, b) => !!b.own - !!a.own); // yours first
  modal(
    "Mission team",
    `<p>${
      single
        ? "Choose one agent."
        : `Choose up to ${app.width} specialists, and Odin will brief each one. Leave blank to let Odin choose.`
    }</p>` +
      agents
        .map(
          (a) =>
            `<label class="pick"><input name="staff" type="${single ? "radio" : "checkbox"}" value="${esc(a.name)}" ${(single ? app.solo === a.name : app.team.includes(a.name)) ? "checked" : ""}><span><b>${esc(a.name)}</b>${esc(a.label)}</span></label>`,
        )
        .join("") +
      '<button class="primary" id="apply">Apply</button>',
  );
  $("apply").onclick = () => {
    const selection = all("[name=staff]:checked").map((i) => i.value);
    if (!single && selection.length > app.width)
      return notify(`Pick up to ${app.width}, or raise the limit in Settings.`);
    if (single) app.solo = selection[0] || "Odin";
    else app.team = selection;
    context();
    closeModal();
    drawMap();
  };
}
