// Turns mission data into HTML. Everything from a model, a file or storage is escaped
// before any markup is added, and links are limited to http(s).
import { number, parseObject, percent } from "./engine.js";

export const esc = (x) =>
  String(x)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

// ------------------------------------------------------------------ markdown

function inline(raw) {
  const kept = [];
  const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
  return esc(raw.replaceAll("\u0000", ""))
    .replace(/(`+)(.+?)\1/g, (_, ticks, code) =>
      keep(`<code>${code.trim()}</code>`),
    )
    .replace(/!\[([^\]]*)\]\([^)\s]*\)/g, "$1")
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi,
      (_, text, url) =>
        keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">`) +
        text +
        keep("</a>"),
    )
    .replace(/\*\*(?=\S)(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w*])\*(?=[^\s*])([^*]+?)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?=\S)([^_]+?)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~(.+?)~~/g, "<s>$1</s>")
    .replace(/\u0000(\d+)\u0000/g, (_, i) => kept[i]);
}

const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .replaceAll("\\|", "\u0001")
    .split("|")
    .map((c) => c.trim().replaceAll("\u0001", "|"));

const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const FENCE = /^\s*(```+|~~~+)\s*([\w+#-]*)/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const ordered = (line) => /^\s*\d/.test(line);

function list(lines, depth) {
  const indent = lines[0].match(ITEM)[1].length,
    items = [];
  for (const line of lines) {
    const m = line.match(ITEM);
    if (m && m[1].length <= indent + 1) items.push({ text: m[3], rest: [] });
    else items.at(-1).rest.push(line);
  }
  const html = items
    .map(({ text, rest }) => {
      const filled = rest.filter(Boolean),
        shift = Math.min(...filled.map((l) => l.search(/\S/)));
      return (
        `<li>${inline(text)}` +
        (filled.length ? markdown(rest.map((l) => l.slice(shift)).join("\n"), depth + 1) : "") +
        "</li>"
      );
    })
    .join("");
  const start = ordered(lines[0]) ? parseInt(lines[0], 10) : 1;
  return ordered(lines[0])
    ? `<ol${start > 1 ? ` start="${start}"` : ""}>${html}</ol>`
    : `<ul>${html}</ul>`;
}

export function markdown(text, depth = 0) {
  // Past this, nesting is a mistake or an attack. Show the rest as plain text.
  if (depth > 8) return `<p>${esc(text)}</p>`;
  const lines = String(text)
    .split(/\r\n?|\n/)
    .map((l) => l.trimEnd());
  let html = "",
    i = 0;
  while (i < lines.length) {
    const line = lines[i],
      fence = line.match(FENCE),
      heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/);
    if (!line.trim()) i++;
    else if (fence) {
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++)
        code.push(lines[i]);
      i++;
      html += `<pre class="code"><code>${esc(code.join("\n"))}</code></pre>`;
    } else if (heading) {
      const level = Math.min(6, Math.max(3, heading[1].length + 1));
      html += `<h${level}>${inline(heading[2])}</h${level}>`;
      i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      html += "<hr>";
      i++;
    } else if (line.includes("|") && DIVIDER.test(lines[i + 1] || "")) {
      const sides = cells(lines[i + 1]).map((c) => /^[^:].*:$/.test(c)),
        row = (l, tag) =>
          "<tr>" +
          cells(l)
            .map(
              (c, k) =>
                `<${tag}${sides[k] ? ' class="num"' : ""}>${inline(c)}</${tag}>`,
            )
            .join("") +
          "</tr>";
      html += `<div class="scroll"><table><thead>${row(line, "th")}</thead><tbody>`;
      for (i += 2; i < lines.length && lines[i].includes("|"); i++)
        html += row(lines[i], "td");
      html += "</tbody></table></div>";
    } else if (/^\s*>/.test(line)) {
      const quote = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++)
        quote.push(lines[i].replace(/^\s*>\s?/, ""));
      html += `<blockquote>${markdown(quote.join("\n"), depth + 1)}</blockquote>`;
    } else if (ITEM.test(line)) {
      const block = [],
        edge = line.search(/\S/);
      // Keep going through nested lines. Stop at other text or another kind of list.
      const belongs = (l) =>
        l.search(/\S/) > edge + 1 || (ITEM.test(l) && ordered(l) === ordered(line));
      for (; i < lines.length; i++) {
        if (!belongs(lines[i] || lines[i + 1] || "")) break;
        block.push(lines[i]);
      }
      html += list(block, depth);
    } else {
      const words = [];
      do words.push(inline(lines[i++].trim()));
      while (
        i < lines.length &&
        lines[i].trim() &&
        !FENCE.test(lines[i]) &&
        !ITEM.test(lines[i]) &&
        !/^\s*(#{1,6}\s|>)/.test(lines[i]) &&
        !(lines[i].includes("|") && DIVIDER.test(lines[i + 1] || ""))
      );
      html += `<p>${words.join("<br>")}</p>`;
    }
  }
  return html;
}

/** Plain opening words of a reply, for one-line previews. */
export const excerpt = (text, size = 110) => {
  const plain = String(text)
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/^\s*\|.*$/gm, " ")
    .replace(/^\s*([-+*]|\d+[.)])\s+/gm, "· ")
    .replace(/[*_`#>|]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s·]+/, "")
    .trim();
  return plain.length > size ? plain.slice(0, size).trimEnd() + "…" : plain;
};

/** What a step produced, as Markdown. Two steps answer in JSON, so spell those out. */
export function stepText(event) {
  const { stage, text, status } = event;
  if (status !== "complete") return text;
  if (stage === "Dispatch") {
    const tasks = Object.entries(parseObject(text) || {});
    if (tasks.length)
      return tasks.map(([agent, task]) => `- **${agent}:** ${task}`).join("\n");
  }
  if (stage === "Tool selection") {
    const args = parseObject(text);
    if (!args)
      return "Not used. The goal does not give the numbers this tool needs.";
    return (
      "Inputs: " +
      Object.entries(args)
        .map(
          ([k, v]) =>
            `${k.replaceAll("_", " ")} ${Number.isFinite(v) ? number(v) : v}`,
        )
        .join(", ")
    );
  }
  return text;
}

// -------------------------------------------------------------------- charts

const tile = (label, value) =>
  `<div class="tile"><span>${esc(label)}</span><b>${esc(value)}</b></div>`;

/** Simulation outcome: where the trials landed and how many met the target. */
export function histogram(sim) {
  const { low, high, likely, threshold, bins, trials } = sim,
    step = (high - low) / bins.length,
    top = Math.max(...bins),
    place = (v) => ((v - low) / (high - low)) * 100,
    odds = percent(sim.probability_at_least_threshold),
    inside = threshold >= low && threshold <= high;
  const columns = bins
    .map((count, i) => {
      const from = low + i * step,
        met = from + step / 2 >= threshold;
      return (
        `<div data-tip="${number(from)} to ${number(from + step)}: ` +
        `${percent(count / trials)} of trials"><i class="${met ? "met" : ""}" ` +
        `style="height:${(count / top) * 100}%"></i></div>`
      );
    })
    .join("");
  const mid = place(likely);
  return (
    `<figure class="chart"><figcaption><b>${odds} of trials reached at least ${number(threshold)}</b>` +
    `<span class="readout" data-rest="Share of ${number(trials)} simulated outcomes, low to high">` +
    `Share of ${number(trials)} simulated outcomes, low to high</span></figcaption>` +
    `<div class="plot" role="img" aria-label="Histogram of simulated outcomes from ${number(low)} to ${number(high)}. ${odds} reached at least ${number(threshold)}.">` +
    `${columns}${inside ? `<span class="target${place(threshold) > 70 ? " flip" : ""}" style="left:${place(threshold)}%"><em>Target ${number(threshold)}</em></span>` : ""}</div>` +
    `<div class="axis"><span>${number(low)}</span>` +
    `${mid > 20 && mid < 80 ? `<span style="left:${mid}%" class="mid">${number(likely)} most likely</span>` : ""}` +
    `<span>${number(high)}</span></div>` +
    `<div class="tiles">${tile("5th percentile", number(sim.p05))}${tile("Median", number(sim.median))}${tile("95th percentile", number(sim.p95))}</div></figure>`
  );
}

const WORD = {
  running: "working",
  complete: "done",
  failed: "failed",
  cancelled: "stopped",
  timeout: "timed out",
  interrupted: "interrupted",
};
export const word = (status) => WORD[status] || status;

/** Every agent step on one clock, so parallel work is visible. */
export function timeline(run, now = Date.now() / 1000) {
  const steps = run.events.filter((e) => e.seconds != null || e.status === "running");
  if (!steps.length) return "<p>No steps yet.</p>";
  const begin = Math.min(...steps.map((e) => e.at)),
    length = (e) => e.seconds ?? Math.max(0, now - e.at),
    span = Math.max(0.1, ...steps.map((e) => e.at - begin + length(e))),
    work = steps.reduce((t, e) => t + length(e), 0),
    secs = (x) => x.toFixed(1) + " s";
  const rows = steps
    .map((e) => {
      const left = ((e.at - begin) / span) * 100,
        width = (length(e) / span) * 100,
        note = e.status === "complete" ? secs(length(e)) : esc(word(e.status));
      return (
        `<li data-tip="${esc(e.agent)}, ${esc(e.stage)}: started at ${secs(e.at - begin)}, took ${secs(length(e))}` +
        `${e.tokens ? `, ${number(e.tokens)} tokens` : ""}"><span>${esc(e.agent)}<small>${esc(e.stage)}</small></span>` +
        `<div><i class="${esc(e.status)}" style="left:${left}%;width:${Math.max(width, 1)}%"></i></div><b>${note}</b></li>`
      );
    })
    .join("");
  return (
    `<div class="tiles">${tile("Elapsed", secs(span))}${tile("Agent work", secs(work))}${tile("Speedup", (work / span).toFixed(1) + "x")}` +
    `${tile("Steps", number(steps.length))}${tile("Model calls", number(run.calls))}${tile("Tokens", run.tokens ? number(run.tokens) : "n/a")}</div>` +
    `<figure class="chart"><figcaption><b>Who worked when</b><span class="readout" data-rest="Seconds from launch">Seconds from launch</span></figcaption>` +
    `<ol class="timeline">${rows}</ol></figure>` +
    (run.demo
      ? "<p>This is a scripted demo, so the step times are paced for show.</p>"
      : "")
  );
}

/** Column summary of an attached CSV. Agents see exactly these figures. */
export function profileTable({ rows, columns }) {
  const body = Object.entries(columns)
    .map(([name, c]) => {
      const gap = c.missing
        ? `${number(c.missing)} (${Math.round((c.missing / rows) * 100)}%)`
        : "0";
      const rest =
        c.mean != null
          ? [c.median, c.mean, c.min, c.max]
              .map((v) => `<td class="num">${number(v)}</td>`)
              .join("")
          : `<td colspan="4">${
              c.distinct === rows
                ? "All different"
                : `${number(c.distinct)} values: ` +
                  (c.top || []).map(([v, n]) => `${esc(v)} (${number(n)})`).join(", ")
            }</td>`;
      return `<tr><th scope="row">${esc(name)}${c.unit ? ` (${esc(c.unit)})` : ""}</th><td class="num">${gap}</td>${rest}</tr>`;
    })
    .join("");
  return (
    `<div class="scroll"><table><caption>${number(rows)} rows. Agents see this summary, never the rows.</caption>` +
    `<thead><tr><th>Column</th><th class="num">Missing</th><th class="num">Median</th><th class="num">Mean</th><th class="num">Min</th><th class="num">Max</th></tr></thead>` +
    `<tbody>${body}</tbody></table></div>`
  );
}
