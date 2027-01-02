import assert from "node:assert/strict";
import { test } from "node:test";
import { simulate, profile } from "../web/engine.js";
import {
  excerpt,
  histogram,
  markdown,
  profileTable,
  stepText,
  timeline,
} from "../web/view.js";

test("formats the Markdown models usually send", () => {
  assert.equal(markdown("## Plan\n**Go** now"), "<h3>Plan</h3><p><strong>Go</strong> now</p>");
  assert.equal(
    markdown("- a\n  - b\n- c\n\n1. x\n\n2. y"),
    "<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul><ol><li>x</li><li>y</li></ol>",
  );
  assert.equal(
    markdown("1. Run:\n   ```sh\n   ls\n   ```\n2. Done"),
    '<ol><li>Run:<pre class="code"><code>ls</code></pre></li><li>Done</li></ol>',
  );
  assert.match(markdown("a | b\n--- | ---:\n1 | 2\n\nend"), /<td class="num">2<\/td>.*<p>end<\/p>/);
  assert.equal(markdown("2*3*4 snake_case_name"), "<p>2*3*4 snake_case_name</p>");
  assert.match(markdown("```js\nif (a<b)"), /<pre class="code"><code>if \(a&lt;b\)<\/code>/);
});

test("never lets a reply add markup, scripts or remote images", () => {
  const html = markdown(
    '<img src=x onerror=alert(1)>\n# <script>\n- <b>\n> <i>\n| <u> |\n|---|\n| <s> |\n' +
      '[x](javascript:alert(1)) ![p](https://evil.test/p.png) [q](https://a.b/"onclick="x)',
  );
  assert.doesNotMatch(html, /<(img|script|b|i|u|s)\b/);
  assert.doesNotMatch(html, /href="javascript/);
  assert.doesNotMatch(html, /evil\.test/);
  assert.doesNotMatch(html, /"onclick=/);
});

test("escapes names and values in charts and tables", () => {
  const table = profileTable(profile("<b>h</b>\n<i>v</i>\n<i>v</i>"));
  assert.doesNotMatch(table, /<[bi]>/);
  assert.match(table, /&lt;i&gt;v/);
  const html = timeline({
    events: [{ agent: "<b>", stage: "s", status: "complete", at: 1, seconds: 2 }],
    calls: 0,
    tokens: 0,
  });
  assert.doesNotMatch(html, /<b>,|<span><b>/);
});

test("histogram reports the simulated odds", () => {
  const sim = simulate(20, 60, 100, 50);
  assert.match(histogram(sim), /72\.2% of trials reached at least 50/);
  assert.equal(sim.bins.reduce((a, b) => a + b), 10000);
});

test("excerpt drops Markdown symbols", () => {
  assert.equal(excerpt("## Hi\n\n**there** `x`"), "Hi there x");
  assert.equal(excerpt("- a\n- b"), "a · b");
});

test("spells out the steps that answer in JSON", () => {
  const step = (stage, text) => stepText({ stage, text, status: "complete" });
  assert.equal(step("Dispatch", '{"Midas":"Costs"}'), "- **Midas:** Costs");
  assert.match(step("Tool selection", "null"), /^Not used/);
  assert.equal(
    step("Tool selection", '{"low":1,"likely":2,"high":3,"threshold":2}'),
    "Inputs: low 1, likely 2, high 3, threshold 2",
  );
  assert.equal(step("Dispatch", "I cannot"), "I cannot");
});

test("deep nesting cannot crash the page", () => {
  const html = markdown(">".repeat(12000) + "<b>");
  assert.ok(html.length > 0);
  assert.doesNotMatch(html, /<b>/);
});

test("escapes a status it does not know", () => {
  const html = timeline({
    events: [{ agent: "a", stage: "s", status: "<img src=x>", at: 1, seconds: 2 }],
    calls: 0,
    tokens: 0,
  });
  assert.doesNotMatch(html, /<img/);
});

test("shows the unit of a money column", () => {
  const table = profileTable(profile('item,price\nA,"$1,200"\nB,$900\n'));
  assert.match(table, /price \(\$\)/);
  assert.match(table, /1,050/);
});
