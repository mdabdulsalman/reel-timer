// One Gemini request, with clear errors and a wait-and-retry for rate limits.
const API = "https://generativelanguage.googleapis.com/v1beta";
const MAX_TRIES = 4;

export function createGemini({ apiKey, model, system, signal, onWait = () => {}, fetcher = fetch }) {
  const headers = { "Content-Type": "application/json", "x-goog-api-key": apiKey };

  return async function callModel(contents, tools) {
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents,
      tools: [{ functionDeclarations: tools }],
      // Flash-Lite defaults to minimal thinking, which can end multi-step tasks early.
      generationConfig: { thinkingConfig: { thinkingLevel: "medium" } },
    });

    for (let attempt = 1; ; attempt++) {
      let response;
      try {
        response = await fetcher(`${API}/models/${encodeURIComponent(model)}:generateContent`, { method: "POST", headers, body, signal });
      } catch (e) {
        if (e.name === "AbortError") throw e;
        throw new Error("Couldn't reach Gemini. Check your internet connection, then try again.");
      }
      const data = await response.json().catch(() => ({}));

      if (response.ok) {
        const candidate = data.candidates?.[0];
        if (!candidate) throw new Error(`Gemini sent no reply (${data.promptFeedback?.blockReason ?? "no reason given"}). Try a different article.`);
        return { content: candidate.content, finishReason: candidate.finishReason };
      }

      const message = data.error?.message ?? `HTTP ${response.status}`;
      const details = JSON.stringify(data.error?.details ?? "");
      const dailyLimit = /PerDay/i.test(details);
      if ([429, 500, 503].includes(response.status) && attempt < MAX_TRIES && !dailyLimit) {
        const asked = Number(/"retryDelay":"([\d.]+)s"/.exec(details)?.[1] ?? /retry in ([\d.]+)s/i.exec(message)?.[1]);
        const seconds = Math.ceil(asked || 5 * 2 ** attempt) + 1;
        onWait(seconds, response.status);
        await sleep(seconds * 1000, signal);
        continue;
      }
      throw new Error(await explain(response.status, message, dailyLimit));
    }
  };

  async function explain(status, message, dailyLimit) {
    if (/API key/i.test(message) || status === 401 || status === 403) return "Gemini didn't accept the API key. Check it in Settings.";
    if (dailyLimit) return "You've used today's Gemini quota for this model. Try tomorrow, or choose another model in Settings.";
    if (status === 429) return "Gemini is still rate-limiting this key. Wait a minute, then try again.";
    if (status === 404) return `Gemini has no model called "${model}". Change it in Settings. ${await availableModels()}`;
    return `Gemini returned an error: ${message}`;
  }

  async function availableModels() {
    try {
      const { models = [] } = await (await fetcher(`${API}/models?pageSize=200`, { headers, signal })).json();
      const names = models.filter((m) => /flash/.test(m.name) && m.supportedGenerationMethods?.includes("generateContent"))
        .map((m) => m.name.replace("models/", ""));
      return names.length ? `Your key can use: ${names.slice(0, 8).join(", ")}.` : "";
    } catch {
      return "";
    }
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}
