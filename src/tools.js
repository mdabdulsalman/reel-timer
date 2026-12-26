// The agent's four tools. Each one has a name, a schema written for the model,
// and errors that tell the model what to do next.
import { checkClaims, estimateDuration, normalise } from "./checks.js";

const text = (description) => ({ type: "string", description });
const WHY = text("One short sentence in English: why you are calling this tool now.");
const SCRIPT = text("The full script: only the words spoken aloud, with no headings, labels, emojis or stage directions.");

const MAX_ARTICLE_CHARS = 20000;
const MIN_ARTICLE_WORDS = 60;

/** ctx is this run's working state: { readPage, saveToStorage, maxSeconds, wordsPerMinute, article, timed, checked, saved } */
export function createTools(ctx) {
  const needArticle = () => {
    if (!ctx.article) throw new Error("No article has been read yet. Call read_article first.");
  };
  const readyToSave = (script) =>
    ctx.timed?.passed && ctx.checked?.passed &&
    ctx.timed.script === normalise(script) && ctx.checked.script === normalise(script);
  const withNextStep = (result, script, otherTool) => {
    if (readyToSave(script)) result.next = "This script passed both checks. Call save_script with exactly this script.";
    else if (result.passed) result.next = `Now run ${otherTool} on exactly this script.`;
    else result.next = "Fix the script, then run both checks again on the new version.";
    return result;
  };

  return {
    read_article: {
      description: "Read the article open in the user's browser tab (or the text they pasted). Returns its title and text. " +
        "Call this first, once. It changes nothing.",
      parameters: { type: "object", properties: { why: WHY }, required: ["why"] },
      async run() {
        const page = await ctx.readPage();
        const body = page.text.trim();
        const count = body.split(/\s+/).filter(Boolean).length;
        if (count < MIN_ARTICLE_WORDS) {
          throw new Error(`Only ${count} words of article text were found, and at least ${MIN_ARTICLE_WORDS} are needed. ` +
            "Stop, and tell the user to open the full article or paste its text into the panel.");
        }
        const cut = body.length > MAX_ARTICLE_CHARS;
        ctx.article = { title: page.title, url: page.url, text: cut ? body.slice(0, MAX_ARTICLE_CHARS) : body };
        return { title: page.title, url: page.url, words: count, shortened: cut, text: ctx.article.text };
      },
    },

    estimate_duration: {
      description: "Measure how many seconds a script takes to say aloud. Returns the seconds, whether it fits the limit, " +
        "and how many words to cut or add. Use it on every new draft. Never guess the length yourself.",
      parameters: { type: "object", properties: { why: WHY, script: SCRIPT }, required: ["why", "script"] },
      async run({ script }) {
        needArticle();
        const result = estimateDuration(script, ctx);
        ctx.timed = { script: normalise(script), passed: result.passed };
        return withNextStep(result, script, "check_claims");
      },
    },

    check_claims: {
      description: "Check a script against the article. Every number, name, quotation and claim must be found in the article. " +
        "Returns each problem with its fix. Use it on every draft whose length passes.",
      parameters: {
        type: "object",
        properties: {
          why: WHY,
          script: SCRIPT,
          claims: {
            type: "array",
            description: "Every fact the script states. Include one for each number in the script. Leave out opinions and jokes.",
            items: {
              type: "object",
              properties: {
                claim: text('The fact in plain English, keeping its numbers in digits. Example: "Sales rose 12 percent in 2025"'),
                source_quote: text("The words in the article that prove it, copied exactly, at least 4 words."),
              },
              required: ["claim", "source_quote"],
            },
          },
          names: {
            type: "array", items: { type: "string" },
            description: 'Every person, company, product and place named in the script. Example: ["Nvidia", "Jensen Huang"]. Use [] if there are none.',
          },
        },
        required: ["why", "script", "claims", "names"],
      },
      async run({ script, claims, names }) {
        needArticle();
        const result = checkClaims(script, claims, names, ctx.article.text);
        ctx.checked = { script: normalise(script), passed: result.passed, claims };
        return withNextStep(result, script, "estimate_duration");
      },
    },

    save_script: {
      description: "Save the finished script for the user. Only works on a script that has passed both estimate_duration " +
        "and check_claims with no edits since. Call it once, at the end.",
      parameters: {
        type: "object",
        properties: { why: WHY, title: text("A short title for the saved script, under 60 characters."), script: SCRIPT },
        required: ["why", "title", "script"],
      },
      async run({ title, script }) {
        needArticle();
        if (ctx.saved) throw new Error("A script is already saved for this run. Give your final answer now.");
        if (!readyToSave(script)) {
          const missing = [["estimate_duration", ctx.timed], ["check_claims", ctx.checked]]
            .filter(([, r]) => !r?.passed || r.script !== normalise(script)).map(([name]) => name);
          throw new Error(`Not saved. This exact script has not passed ${missing.join(" or ")}. Run that on this script, fix any problems, then save.`);
        }
        ctx.saved = {
          title, script: script.trim(), seconds: estimateDuration(script, ctx).seconds, claims: ctx.checked.claims,
          source: { title: ctx.article.title, url: ctx.article.url }, savedAt: new Date().toISOString(),
        };
        await ctx.saveToStorage(ctx.saved);
        return { saved: true, title, seconds: ctx.saved.seconds };
      },
    },
  };
}

/** The part of each tool the model sees. */
export const declarations = (tools) =>
  Object.entries(tools).map(([name, { description, parameters }]) => ({ name, description, parameters }));

/** Compare arguments with the schema. Returns a message for the model, or null when they are fine. */
export function argumentProblem(schema, value, path = "arguments") {
  const kind = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  if (kind !== schema.type) return `${path} must be ${schema.type}, but you sent ${kind}.`;
  if (kind === "array") {
    for (const [i, item] of value.entries()) {
      const problem = argumentProblem(schema.items, item, `${path}[${i}]`);
      if (problem) return problem;
    }
  }
  if (kind === "object") {
    for (const key of schema.required ?? []) {
      // A missing explanation is not worth a failed step.
      if (!(key in value) && key !== "why") return `${path} is missing "${key}": ${schema.properties[key].description ?? key}`;
    }
    for (const [key, item] of Object.entries(value)) {
      if (!schema.properties[key]) continue;
      const problem = argumentProblem(schema.properties[key], item, `${path}.${key}`);
      if (problem) return problem;
    }
  }
  if (kind === "string" && !value.trim() && path !== "arguments.why") return `${path} is empty.`;
  return null;
}

/** Run one tool. A failure becomes a message for the model; it never crashes the loop. */
export async function runTool(tools, name, args) {
  const tool = Object.hasOwn(tools, name) ? tools[name] : null;
  if (!tool) return { error: `Unknown tool "${name}". Available tools: ${Object.keys(tools).join(", ")}.` };
  const problem = argumentProblem(tool.parameters, args);
  if (problem) return { error: `Bad arguments for ${name}: ${problem}` };
  try {
    return await tool.run(args);
  } catch (e) {
    return { error: e.message };
  }
}
