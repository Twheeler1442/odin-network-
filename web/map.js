// The live map. Nodes are created once and then updated, so keyboard focus and hover
// survive every step of a mission.
import { roster } from "./agents.js";
import { app } from "./state.js";
import { $, all, icon, put } from "./ui.js";
import { esc, word } from "./view.js";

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
const MARKS = { complete: "done", failed: "failed" };
const nodes = new Map(); // agent name -> its button and its line to the center
let zoom = 1,
  open = () => {};

/** What each agent did last. An agent can have two steps open at once: busy wins. */
function latest(run) {
  const steps = {};
  for (const e of run?.events || [])
    if (steps[e.agent]?.status !== "running") steps[e.agent] = e;
  return steps;
}

function create(name) {
  const button = document.createElement("button"),
    line = document.createElementNS("http://www.w3.org/2000/svg", "g");
  button.dataset.name = name;
  button.innerHTML = `<i>${icon(name)}</i><b>${esc(name)}</b><small></small><span class="sr"></span>`;
  button.onclick = () => open(name);
  $("graph").append(button);
  $("lines").append(line);
  return { button, line };
}

export function drawMap() {
  if (!app.config) return;
  const graph = $("graph"),
    w = graph.clientWidth,
    h = graph.clientHeight,
    steps = latest(app.run),
    active = app.run?.status === "running",
    still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const shown = roster().filter((a) => !a.own || steps[a.name] || app.team.includes(a.name));
  const cx = w / 2,
    cy = h / 2 - 9,
    rx = Math.min(w * 0.39, h * 0.74) * zoom,
    ry = Math.min(h * 0.354, rx * 0.96) * zoom;
  $("rings").ownerSVGElement.setAttribute("viewBox", `0 0 ${w} ${h}`);
  put(
    $("rings"),
    [0.45, 0.73, 1, 1.2]
      .map(
        (scale) =>
          `<ellipse cx="${cx}" cy="${cy}" rx="${rx * scale}" ry="${ry * scale}" stroke="#9387da" opacity=".18" stroke-dasharray="${scale === 1 ? "0" : "3 6"}"/>`,
      )
      .join(""),
  );
  for (const [name, { button, line }] of nodes)
    if (!shown.some((a) => a.name === name)) {
      button.remove();
      line.remove();
      nodes.delete(name);
    }
  let working = 0;
  shown.forEach(({ name, label }, i) => {
    if (!nodes.has(name)) nodes.set(name, create(name));
    const { button, line } = nodes.get(name),
      angle = ((i - 1) * Math.PI * 2) / (shown.length - 1),
      x = cx + (i ? rx * Math.sin(angle) : 0),
      y = cy - (i ? ry * Math.cos(angle) : 0),
      c = colors[i % colors.length],
      step = steps[name],
      busy = active && step?.status === "running",
      [, , small, hidden] = button.children;
    working += busy;
    button.className = `node ${i ? "" : "core"} ${busy ? "busy" : MARKS[step?.status] || ""}`;
    button.style.cssText = `left:${x}px;top:${y}px;--c:${c}`;
    put(small, esc(busy ? step.stage : label));
    put(hidden, step ? ", " + esc(word(busy ? "running" : step.status)) : "");
    if (!i) return;
    const d = `M${cx} ${cy} L${x} ${y}`;
    put(
      line,
      `<path stroke="${c}" opacity="${busy ? 1 : 0.32}" d="${d}"/>` +
        (still
          ? ""
          : `<circle r="${busy ? 3 : 1.7}" fill="${c}" stroke="none"><animateMotion path="${d}" dur="${busy ? 1 : 5 + (i % 3)}s" begin="-${i * 1.4}s" repeatCount="indefinite"/></circle>`),
    );
  });
  $("legend").textContent =
    `${shown.length} agents · ` + (active ? `${working} active` : "Ready");
}

/** Wire the map once. `onOpen` runs with an agent's name when it is pressed. */
export function setupMap(onOpen) {
  open = onOpen;
  new ResizeObserver(drawMap).observe($("graph"));
  for (const b of all("[data-zoom]"))
    b.onclick = () => {
      const delta = +b.dataset.zoom;
      zoom = delta ? Math.max(0.7, Math.min(1.14, zoom + delta)) : 1;
      drawMap();
    };
}
