// Starts the workspace, follows missions and switches models.
import { agentInfo, directory, pickTeam } from "./agents.js";
import {
  clearComposer,
  context,
  pickScene,
  setComposer,
  setupComposer,
} from "./composer.js";
import { connect, guide, history, login, settings, setupDialogs } from "./dialogs.js";
import { render, select, setupFeed } from "./feed.js";
import { createLocal } from "./local.js";
import { setupMap } from "./map.js";
import { api, app, inArtifact, memo } from "./state.js";
import { $, all, closeModal, icon, notify } from "./ui.js";
import { esc } from "./view.js";

const LAST = "odin.last";
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Follow a mission until it ends. A dropped connection is retried, not fatal. */
async function watch(id) {
  const ticket = ++app.watching;
  memo.set(LAST, id);
  let live = false,
    misses = 0;
  while (ticket === app.watching) {
    let state;
    try {
      state = await api("runs/" + id);
    } catch (error) {
      if (ticket !== app.watching || error.status === 401) return;
      if (error.status === 404) {
        memo.set(LAST);
        app.run = null;
        return render();
      }
      if (error.status && error.status < 500 && error.status !== 429) throw error;
      $("status").textContent = "Reconnecting";
      await pause(Math.min(10000, 1000 * 2 ** misses++));
      continue;
    }
    if (ticket !== app.watching) return;
    misses = 0;
    app.run = state;
    render();
    if (state.status !== "running") {
      // Show the result as it lands, unless the reader has moved to another tab.
      if (live && state.answer && app.tab === "activity") {
        select("report");
        if (innerWidth <= 960)
          document.querySelector("aside").scrollIntoView({ behavior: "smooth" });
      }
      return;
    }
    live = true;
    await pause(app.local ? 250 : 750);
  }
}

/** Back to an empty workspace. */
function reset() {
  app.watching++;
  memo.set(LAST);
  app.run = null;
  clearComposer();
  select("activity");
  $("goal").focus({ preventScroll: true });
}

/** Apply the current model: demo or live, server or browser. */
async function refresh() {
  app.config = await api("config");
  const { config, local, network } = app,
    { demo } = config;
  const badge = $("connection");
  badge.textContent = config.reconnect
    ? "Reconnect"
    : demo
      ? "Demo mode"
      : local
        ? config.agents[0].model
        : "Connected";
  badge.classList.toggle("sample", demo);
  badge.title = local ? "Change model" : "Settings";
  badge.onclick = local ? connect : settings;
  $("foot").innerHTML = demo
    ? "Scripted demo. " +
      (local
        ? `<button type="button" class="link" id="upgrade">${config.reconnect ? "Enter your key again" : "Connect a model"}</button> to run your own goals.`
        : "Set ODIN_MODEL on the server to run your own goals.")
    : (matchMedia("(hover: hover)").matches ? "Ctrl or ⌘ + Enter to launch. " : "") +
      '<span id="cost"></span>';
  if ($("upgrade")) $("upgrade").onclick = connect;
  setComposer(demo);
  $("scenes").hidden = false;
  $("scenes").innerHTML = network.scenarios
    .map((s, i) => `<button type="button" data-scene="${i}">${esc(s.title)}</button>`)
    .join("");
  for (const b of all("[data-scene]", $("scenes")))
    b.onclick = () => pickScene(+b.dataset.scene);
  context();
  render();
}

/** True when this page is on a static host and has to run the network itself. */
async function isStatic() {
  if (inArtifact()) return true;
  const { edition } = await (await fetch("edition.json")).json();
  return edition !== "server";
}

/** Other people's sites can live at the same address here and read what is stored. */
const sharedAddress = () => /\.(github|gitlab)\.io$/.test(location.hostname);

async function start() {
  try {
    if (!app.network) {
      const network = await (await fetch("network.json")).json();
      if (await isStatic()) {
        app.local = createLocal(network, {
          shared: sharedAddress(),
          locks: navigator.locks,
        });
        // Resolves only inside Claude, where the agents can run on Claude itself.
        window.claude?.use?.("sample").then((sample) => {
          if (!sample) return;
          app.local.offerClaude(sample);
          if (app.run?.status !== "running") refresh();
        });
      }
      app.network = network;
    }
    await refresh();
  } catch (error) {
    if (error.status === 401) return;
    $("connection").textContent = "Offline";
    notify(error.status ? error.message : "Could not reach Odin. Retrying.");
    await pause(4000);
    return start();
  }
  if (memo.get(LAST)) await watch(memo.get(LAST));
}

for (const b of all("[data-icon]"))
  b.insertAdjacentHTML("afterbegin", icon(b.dataset.icon));
window.addEventListener("unhandledrejection", (e) =>
  notify(e.reason?.message || "Something went wrong."),
);
// A token that was sent and refused deserves an explanation. A first visit does not.
app.locked = () => login(!!app.key);
setupMap(agentInfo);
setupFeed(watch, reset);
setupComposer(watch);
setupDialogs({
  start,
  refresh,
  reset,
  follow(id) {
    select("activity");
    watch(id);
  },
});
$("close").onclick = closeModal;
$("dialog").onclick = (e) => {
  // Braces matter: returning false from a handler would cancel every click inside.
  if (e.target === $("dialog")) closeModal();
};
$("home").onclick = () => $("goal").focus();
$("fresh").onclick = reset;
$("agents").onclick = directory;
$("team").onclick = pickTeam;
$("guide").onclick = guide;
$("history").onclick = history;
$("settings").onclick = () => app.config && settings();
start();
