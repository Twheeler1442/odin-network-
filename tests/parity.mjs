// Runs the browser edition on the cases test_parity.py sends, and prints the results.
import { readFileSync } from "node:fs";
import * as engine from "../web/engine.js";
import { check } from "../web/local.js";

const cases = JSON.parse(readFileSync(0, "utf8"));
const network = JSON.parse(
  readFileSync(new URL("../web/network.json", import.meta.url), "utf8"),
);
/** The result of fn, or what `refused` makes of its error. */
const attempt = (fn, refused) => {
  try {
    return fn();
  } catch (error) {
    if (error instanceof TypeError || error instanceof ReferenceError) throw error;
    return refused(error);
  }
};
console.error = () => {};

async function mission({ state, live, trouble }) {
  const prompts = [];
  globalThis.fetch = async (url, { body }) => {
    const { messages } = JSON.parse(body),
      user = messages[1].content;
    prompts.push(messages.map((m) => m.content).join("\n"));
    let text =
        cases.replies.find(([cue]) => user.includes(cue))?.[1] || "verified result",
      reason = "stop";
    if (trouble?.times && user.includes(trouble.cue)) {
      trouble.times--;
      if (trouble.kind === "drop") throw new TypeError("terminated");
      else if (trouble.kind === "cut") reason = "length";
      else if (trouble.kind === "long") text = text.includes("{") ? text : cases.long;
      else return new Response("", { status: +trouble.kind });
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: text }, finish_reason: reason }],
        usage: { total_tokens: 17 },
      }),
    );
  };
  const provider = live
    ? new engine.HttpProvider({ url: "https://model.test/v1", model: "m", backoff: 0 })
    : null;
  try {
    await new engine.Mission(state, { network, provider, pace: 0 }).run();
  } catch (error) {
    if (!(error instanceof engine.MissionError)) throw error;
    state.error = error.message;
  }
  engine.salvage(state, network.texts);
  return { state, prompts };
}

const missions = [];
for (const m of cases.missions) missions.push(await mission(m));
console.log(
  JSON.stringify({
    profiles: cases.profiles.map((raw) =>
      attempt(
        () => engine.profile(raw),
        (e) => e.message,
      ),
    ),
    simulations: cases.simulations.map((a) =>
      attempt(
        () => {
          const data = engine.simulate(...a);
          return { data, text: engine.describe(data) };
        },
        () => "rejected",
      ),
    ),
    objects: cases.objects.map(engine.parseObject),
    missions,
    tools: Object.keys(engine.CALCULATIONS),
    requests: cases.requests.map((body) =>
      attempt(
        () => check({ goal: "x", ...body }, network) && "accepted",
        (e) => e.message,
      ),
    ),
  }),
);
