import assert from "node:assert/strict";
import { test } from "node:test";
import { runAgent } from "../src/agent.js";
import { createGemini } from "../src/gemini.js";
import { toMarkdown } from "../src/log.js";
import { createTools } from "../src/tools.js";
import { ARTICLE } from "./article.js";

const GOOD = "Pune mein 120 robots kaam kar rahe hain. " + Array(84).fill("shabd").join(" ") + ".";
const LONG = GOOD + " " + Array(60).fill("extra").join(" ");
const claims = [{ claim: "The site has 120 robots", source_quote: "warehouse in Pune run by 120 robots" }];
const names = ["Pune"];

const call = (name, args = {}) => ({ role: "model", parts: [{ functionCall: { id: `id-${name}`, name, args: { why: `Using ${name}.`, ...args } }, thoughtSignature: "sig" }] });
const say = (text) => ({ role: "model", parts: [{ text }] });

/** Runs the real loop and tools with a scripted stand-in for the LLM. */
async function play(replies, { page = { title: "Test", url: "https://example.com", text: ARTICLE }, ...options } = {}) {
  const ctx = { readPage: async () => page, saveToStorage: async () => {}, maxSeconds: 45, wordsPerMinute: 150 };
  const events = [];
  const sent = [];
  const outcome = await runAgent({
    request: "Go", tools: createTools(ctx), isSaved: () => Boolean(ctx.saved), onEvent: (e) => events.push(e),
    callModel: async (contents) => {
      sent.push(structuredClone(contents));
      return { content: replies[Math.min(sent.length, replies.length) - 1], finishReason: "STOP" };
    },
    ...options,
  });
  return { outcome, events, sent, ctx, results: events.filter((e) => e.type === "tool_result").map((e) => e.result) };
}

test("drafts, fails, fixes, passes and saves", async () => {
  const { outcome, results, sent, ctx } = await play([
    call("read_article"), call("estimate_duration", { script: LONG }), call("estimate_duration", { script: GOOD }),
    call("check_claims", { script: GOOD, claims, names }), call("save_script", { title: "Robots", script: GOOD }), say("Done."),
  ]);
  assert.equal(outcome.status, "done");
  assert.deepEqual(results.slice(1, 4).map((r) => r.passed), [false, true, true]);
  assert.equal(ctx.saved.script, GOOD);
  // Every call carries the whole history, unchanged, with signatures and matching ids.
  sent.forEach((contents, i) => assert.equal(contents.length, 1 + i * 2));
  assert.equal(sent.at(-1)[1].parts[0].thoughtSignature, "sig");
  assert.equal(sent.at(-1)[2].parts[0].functionResponse.id, "id-read_article");
});

test("a script that hasn't passed, or was edited afterwards, can't be saved", async () => {
  const { results, ctx } = await play([
    call("read_article"), call("save_script", { title: "T", script: GOOD }),
    call("estimate_duration", { script: GOOD }), call("check_claims", { script: GOOD, claims, names }),
    call("save_script", { title: "T", script: GOOD + " Aur 500 log." }), say("Done."),
  ], { maxCalls: 6 });
  assert.match(results[1].error, /has not passed estimate_duration or check_claims/);
  assert.match(results[4].error, /Not saved/);
  assert.equal(ctx.saved, undefined);
});

test("mistakes come back as advice instead of crashing", async () => {
  const { results } = await play([
    call("estimate_duration", { script: GOOD }), call("search_web"), call("read_article"),
    call("estimate_duration"), call("check_claims", { script: GOOD, claims: ["x"], names }), say("CANNOT: test over"),
  ]);
  assert.match(results[0].error, /Call read_article first/);
  assert.match(results[1].error, /Available tools: read_article/);
  assert.match(results[3].error, /missing "script"/);
  assert.match(results[4].error, /claims\[0\] must be object/);
});

test("a short page ends the run with a reason", async () => {
  const { outcome, results } = await play([call("read_article"), say("CANNOT: The page has no article.")], { page: { title: "", url: "", text: "Login" } });
  assert.match(results[0].error, /Only 1 words/);
  assert.deepEqual([outcome.status, outcome.answer], ["failed", "The page has no article."]);
});

test("stopping early gets a nudge, and the loop always ends", async () => {
  const { outcome, sent } = await play([say("I think I'm done.")]);
  assert.equal(outcome.status, "failed");
  assert.equal(sent.length, 3);
  assert.match(sent[1].at(-1).parts[0].text, /Nothing is saved yet/);
  const endless = await play([call("read_article"), call("estimate_duration", { script: LONG })]);
  assert.equal(endless.outcome.status, "limit");
  assert.equal(endless.sent.length, 16);
});

test("Gemini errors are explained, and rate limits are retried", async () => {
  const reply = (status, body) => ({ ok: status === 200, status, json: async () => body });
  const make = (responses, extra) => createGemini({ apiKey: "k", model: "m", system: "s", fetcher: async () => responses.shift(), ...extra });
  const ok = reply(200, { candidates: [{ content: say("hi"), finishReason: "STOP" }] });
  const waits = [];
  const limited = reply(429, { error: { message: "Please retry in 0.01s", details: [] } });
  assert.equal((await make([limited, ok], { onWait: (s) => waits.push(s) })([], [])).content.parts[0].text, "hi");
  assert.equal(waits.length, 1);
  await assert.rejects(make([reply(400, { error: { message: "API key not valid." } })])([], []), /Check it in Settings/);
  await assert.rejects(make([reply(429, { error: { message: "x", details: [{ quotaId: "RequestsPerDayPerProject" }] } })])([], []), /today's Gemini quota/);
});

test("the log lists the tools used and leaves out signatures", async () => {
  const { events, outcome } = await play([call("read_article"), call("estimate_duration", { script: GOOD }), say("CANNOT: stop")]);
  const log = toMarkdown({ startedAt: "now", model: "m", system: "s", request: "r", events, status: outcome.status, contents: outcome.contents });
  assert.match(log, /Tools used: read_article x1, estimate_duration x1/);
  assert.doesNotMatch(log, /"sig"/);
});
