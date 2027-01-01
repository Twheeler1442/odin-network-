// Runs the browser engine on the cases test_parity.py sends, and prints the results.
import { readFileSync } from "node:fs";
import * as engine from "../web/engine.js";

const cases = JSON.parse(readFileSync(0, "utf8"));
const network = JSON.parse(
  readFileSync(new URL("../web/network.json", import.meta.url), "utf8"),
);
const attempt = (fn) => {
  try {
    return fn();
  } catch (error) {
    if (error instanceof RangeError) return "rejected";
    throw error;
  }
};

async function mission({ state, live }) {
  const prompts = [];
  globalThis.fetch = async (url, { body }) => {
    const { messages } = JSON.parse(body);
    prompts.push(messages.map((m) => m.content).join("\n"));
    const text =
      cases.replies.find(([cue]) => messages[1].content.includes(cue))?.[1] ||
      "verified result";
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: text } }],
        usage: { total_tokens: 17 },
      }),
    );
  };
  const provider = live
    ? new engine.HttpProvider({ url: "https://model.test/v1", model: "m" })
    : null;
  await new engine.Mission(state, { network, provider, pace: 0 }).run();
  return { state, prompts };
}

const missions = [];
for (const m of cases.missions) missions.push(await mission(m));
console.log(
  JSON.stringify({
    profiles: cases.profiles.map((raw) => attempt(() => engine.profile(raw))),
    simulations: cases.simulations.map((a) => {
      const data = attempt(() => engine.simulate(...a));
      return data === "rejected" ? data : { data, text: engine.describe(data) };
    }),
    objects: cases.objects.map(engine.parseObject),
    missions,
    tools: Object.entries(engine.TOOLS).map(([agent, t]) => [agent, t.name, t.inputs]),
  }),
);
