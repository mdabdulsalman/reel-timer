// Turns a run into a Markdown log for the repository. The API key is never part of a run.

export function toMarkdown({ startedAt, model, system, request, events, status, contents }) {
  const used = {};
  for (const e of events) if (e.type === "tool_call") used[e.name] = (used[e.name] ?? 0) + 1;
  const llmCalls = events.filter((e) => e.type === "llm_call").length;
  const list = Object.entries(used).map(([name, n]) => `${name} x${n}`).join(", ") || "none";

  const lines = [
    "# Reel Timer run", "",
    `- Date: ${startedAt}`, `- Model: ${model}`, `- Result: ${status}`,
    `- LLM calls: ${llmCalls}`, `- Tools used: ${list}`, "",
    "## System prompt", "", block(system), "## User request", "", block(request), "## Steps", "",
  ];
  for (const e of events) {
    if (e.type === "llm_call") lines.push(`### LLM call ${e.call}`, "", `Sent the full history: ${e.messages} message${e.messages === 1 ? "" : "s"}.`, "");
    if (e.type === "thought") lines.push(`**Reasoning:** ${e.text}`, "");
    if (e.type === "tool_call") lines.push(`**Tool call:** \`${e.name}\``, "", block(json(e.args), "json"));
    if (e.type === "tool_result") lines.push(`**Tool result:** \`${e.name}\``, "", block(json(e.result), "json"));
    if (e.type === "note") lines.push(`**Note:** ${e.text}`, "");
    if (e.type === "answer") lines.push(`**Final answer:** ${e.text}`, "");
    if (e.type === "error") lines.push(`**Error:** ${e.text}`, "");
  }
  if (contents) {
    const readable = JSON.parse(JSON.stringify(contents, (key, value) => (key === "thoughtSignature" ? "(signature removed)" : value)));
    lines.push("## Raw conversation", "", "Exactly what was sent to and received from Gemini.", "", block(json(readable), "json"));
  }
  return lines.join("\n");
}

const json = (value) => JSON.stringify(value, null, 2);

function block(content, language = "") {
  const longest = Math.max(2, ...(content.match(/`+/g) ?? []).map((t) => t.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${content}\n${fence}\n`;
}
