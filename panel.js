// The side panel: collects the settings, starts a run, and draws each step as it happens.
import { runAgent, systemPrompt } from "./src/agent.js";
import { createGemini } from "./src/gemini.js";
import { toMarkdown } from "./src/log.js";
import { createTools } from "./src/tools.js";

const $ = (id) => document.getElementById(id);
const DEFAULTS = {
  apiKey: "",
  model: "gemini-3.5-flash-lite",
  pace: 150,
  style: "Casual, confident and deadpan. Short, punchy lines.",
};
const KEPT_SCRIPTS = 20;

let settings = { ...DEFAULTS };
let run = null; // the current or latest run, used for the log
let stopper = null;

// ---------- Settings ----------

async function loadSettings() {
  const stored = await chrome.storage.local.get(["settings", "scripts"]);
  settings = { ...DEFAULTS, ...stored.settings };
  $("api-key").value = settings.apiKey;
  $("model").value = settings.model;
  $("pace").value = settings.pace;
  $("style").value = settings.style;
  if (!settings.apiKey) showSettings(true);
  showSaved(stored.scripts ?? []);
}

function showSettings(open) {
  $("settings").hidden = !open;
  $("settings-toggle").setAttribute("aria-expanded", String(open));
}

$("settings-toggle").addEventListener("click", () => showSettings($("settings").hidden));

$("settings").addEventListener("submit", async (event) => {
  event.preventDefault();
  settings = {
    apiKey: $("api-key").value.trim(),
    model: $("model").value.trim() || DEFAULTS.model,
    pace: Number($("pace").value) || DEFAULTS.pace,
    style: $("style").value.trim() || DEFAULTS.style,
  };
  await chrome.storage.local.set({ settings });
  showSettings(false);
  say("Settings saved.");
});

// ---------- Reading the article ----------

async function readPage() {
  const pasted = $("pasted").value.trim();
  if (pasted) return { title: "Pasted article", url: "", text: pasted };

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let result;
  try {
    [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractArticle });
  } catch {
    throw new Error("Chrome hasn't allowed reading this tab. Stop, and tell the user to click the Reel Timer toolbar icon " +
      "while the article is open, then try again. Chrome's own pages and PDFs can't be read, so for those they should paste the text.");
  }
  return result;
}

/** Runs inside the web page, so it can't use anything defined outside it. */
function extractArticle() {
  const paragraphs = (root) => [...root.querySelectorAll("h1, h2, h3, p, li, blockquote")]
    .filter((el) => !el.closest("nav, header nav, footer, aside, form, [aria-hidden='true']") && el.getClientRects().length)
    .filter((el) => !el.parentElement.closest("p, li, blockquote"))
    .map((el) => el.innerText.replace(/\s+/g, " ").trim())
    .filter(Boolean).join("\n");
  const candidates = [...document.querySelectorAll("article, [role='article'], main, [role='main']")].map(paragraphs);
  let text = candidates.sort((a, b) => b.length - a.length)[0] ?? "";
  if (text.length < 600) text = paragraphs(document.body);
  if (text.length < 600) text = document.body.innerText;
  return { title: document.querySelector("h1")?.innerText.trim() || document.title, url: location.href.split("#")[0], text };
}

// ---------- Running the agent ----------

$("run").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!settings.apiKey) {
    showSettings(true);
    say("Add your Gemini API key in Settings, then save.", true);
    $("api-key").focus();
    return;
  }

  const maxSeconds = Number($("length").value);
  const angle = $("angle").value.trim();
  const request = `Turn this article into a Hinglish reel script of at most ${maxSeconds} seconds.` + (angle ? ` Angle: ${angle}` : "");
  const system = systemPrompt({ maxSeconds, style: settings.style, wordsPerMinute: settings.pace });
  const context = { readPage, saveToStorage, maxSeconds, wordsPerMinute: settings.pace };

  stopper = new AbortController();
  run = { startedAt: new Date().toISOString(), model: settings.model, system, request, events: [], status: "running", contents: null };
  resetView(maxSeconds);
  setRunning(true);
  say("Starting.");

  try {
    const outcome = await runAgent({
      request,
      tools: createTools(context),
      isSaved: () => Boolean(context.saved),
      signal: stopper.signal,
      onEvent: record,
      callModel: createGemini({
        apiKey: settings.apiKey, model: settings.model, system, signal: stopper.signal,
        onWait: (seconds, status) => record({ type: "note", text: `Gemini ${status === 429 ? "rate limit reached" : "is busy"}. Waiting ${seconds} seconds.` }),
      }),
    });
    run.status = outcome.status;
    run.contents = outcome.contents;
    if (outcome.status === "done") say(outcome.answer || "Script saved.");
    if (outcome.status === "failed") say(outcome.answer, true);
    if (outcome.status === "limit") say("No draft passed both checks in 16 LLM calls, so nothing was saved. Try a longer limit or a different angle.", true);
  } catch (error) {
    const stopped = stopper.signal.aborted;
    run.status = stopped ? "stopped" : "error";
    if (!stopped) run.events.push({ type: "error", text: error.message });
    say(stopped ? "Stopped. Nothing was saved from this run." : error.message, !stopped);
    if (context.saved) say(`Script saved. The closing message failed: ${error.message}`, true);
  } finally {
    if (context.saved) showResult(context.saved);
    setRunning(false);
  }
});

$("stop").addEventListener("click", () => stopper?.abort());

async function saveToStorage(script) {
  const { scripts = [] } = await chrome.storage.local.get("scripts");
  const kept = [script, ...scripts].slice(0, KEPT_SCRIPTS);
  await chrome.storage.local.set({ scripts: kept });
  showSaved(kept);
}

// ---------- Drawing ----------

function make(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text; // textContent, so page text can never run as HTML
  return element;
}

function say(text, problem = false) {
  $("status").hidden = false;
  $("status").textContent = text;
  $("status").classList.toggle("problem", problem);
}

function setRunning(running) {
  $("start").disabled = running;
  $("start").textContent = running ? "Working" : "Write the script";
  $("stop").hidden = !running;
}

function resetView(maxSeconds) {
  for (const id of ["steps", "bars", "claims"]) $(id).replaceChildren();
  $("result").hidden = $("drafts").hidden = true;
  $("trace").hidden = false;
  // The scale runs to twice the limit, so an over-long draft visibly sticks out.
  $("ruler").dataset.scale = maxSeconds * 2;
  $("window").style.left = `${((maxSeconds - 10) / (maxSeconds * 2)) * 100}%`;
  $("window").style.width = `${(10 / (maxSeconds * 2)) * 100}%`;
  $("window-label").textContent = `${maxSeconds - 10} to ${maxSeconds} s`;
}

let currentStep = null;

function record(event) {
  run.events.push(event);
  if (event.type === "llm_call") {
    say(`Thinking. LLM call ${event.call}.`);
    return;
  }
  if (event.type === "tool_result") {
    drawResult(event);
    return;
  }
  const step = make("li");
  if (event.type === "tool_call") {
    const previous = $("steps").lastElementChild;
    const joined = previous?.dataset.waiting ? previous : step;
    delete joined.dataset.waiting;
    joined.append(make("p", "tool", event.name));
    if (Object.keys(event.args).length) joined.append(raw("What it sent", event.args));
    if (joined === step) $("steps").append(step);
    currentStep = joined;
    say(`Running ${event.name}.`);
    return;
  }
  step.append(make("p", "why", event.text));
  if (event.type === "thought") step.dataset.waiting = "true";
  $("steps").append(step);
}

function drawResult({ name, result }) {
  const [text, good] = summarise(name, result);
  currentStep.querySelector(".tool").after(make("p", `outcome ${good ? "good" : "bad"}`, text));
  if (result.problems?.length) {
    const list = make("ul", "problems");
    for (const p of result.problems) list.append(make("li", "", p.text ? `${p.type}: ${p.text}` : p.type));
    currentStep.querySelector(".outcome").after(list);
  }
  currentStep.append(raw("What it got back", result));
  if (name === "estimate_duration" && !result.error) drawBar(result);
}

function summarise(name, result) {
  if (result.error) return [result.error, false];
  if (name === "read_article") return [`Read ${result.words} words from "${result.title}"`, true];
  if (name === "estimate_duration") return [`${result.seconds} seconds. ${result.passed ? "Fits." : result.fix}`, result.passed];
  if (name === "check_claims") {
    const c = result.checked;
    const n = result.problems.length;
    return result.passed
      ? [`Everything matches: ${count(c.claims, "claim")}, ${count(c.numbers, "number")}, ${count(c.names, "name")}.`, true]
      : [`${count(n, "problem")} found`, false];
  }
  return [`Saved "${result.title}"`, true];
}

const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function raw(label, data) {
  const details = make("details");
  details.append(make("summary", "", label), make("pre", "", JSON.stringify(data, null, 2)));
  return details;
}

function drawBar({ seconds, passed }) {
  $("drafts").hidden = false;
  const item = make("li", passed ? "fits" : "");
  const bar = make("div", "bar", `${seconds} s`);
  bar.style.width = `${Math.min(100, (seconds / Number($("ruler").dataset.scale)) * 100)}%`;
  item.setAttribute("aria-label", `Draft ${$("bars").children.length + 1}: ${seconds} seconds, ${passed ? "fits" : "doesn't fit"}`);
  item.append(bar);
  $("bars").append(item);
}

function showResult({ title, script, seconds, claims }) {
  $("result").hidden = false;
  $("result-title").textContent = title;
  $("result-meta").textContent = `About ${seconds} seconds at your pace`;
  $("script").textContent = script;
  $("claims-summary").textContent = `Where ${count(claims.length, "claim")} came from`;
  $("claims").replaceChildren(...claims.flatMap(({ claim, source_quote }) => {
    const quote = make("dd");
    quote.append(make("mark", "", source_quote));
    return [make("dt", "", claim), quote];
  }));
}

function showSaved(scripts) {
  $("saved").hidden = !scripts.length;
  $("saved-summary").textContent = `Saved scripts (${scripts.length})`;
  $("saved-list").replaceChildren(...scripts.map((script) => {
    const item = make("li");
    const open = make("button", "secondary", "Open");
    open.type = "button";
    open.setAttribute("aria-label", `Open ${script.title}`);
    open.addEventListener("click", () => {
      showResult(script);
      $("result").scrollIntoView({ block: "start" });
    });
    item.append(make("span", "", script.title), open);
    return item;
  }));
}

// ---------- Copying and the log ----------

async function copy(button, text) {
  const label = button.dataset.label ??= button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Couldn't copy";
  }
  setTimeout(() => (button.textContent = label), 1500);
}

$("copy-script").addEventListener("click", (e) => copy(e.currentTarget, $("script").textContent));
$("copy-log").addEventListener("click", (e) => copy(e.currentTarget, toMarkdown(run)));
$("download-log").addEventListener("click", () => {
  const link = make("a");
  link.href = URL.createObjectURL(new Blob([toMarkdown(run)], { type: "text/markdown" }));
  link.download = `run-${run.startedAt.slice(0, 16).replace(/[:T]/g, "-")}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

loadSettings();
