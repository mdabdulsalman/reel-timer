// Plain code that measures a script. No LLM in this file.
// The agent cannot talk its way past these checks: they give the same answer every time.

// ---------- Numbers ----------

const SCALES = {
  hundred: 100, thousand: 1e3, hazaar: 1e3, hazar: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5,
  million: 1e6, crore: 1e7, crores: 1e7, cr: 1e7, billion: 1e9, trillion: 1e12,
};
const SHORT_SCALES = { k: 1e3, m: 1e6, mn: 1e6, b: 1e9, bn: 1e9, tn: 1e12, trn: 1e12 };
// "lakh crore" and "thousand crore" multiply together.
const scaleOf = (text) => text.toLowerCase().split(/\s+/).reduce((total, word) => total * SCALES[word], 1);
const PERCENT = "%|percentage|percent|per cent|pct|pratishat|fisadi";
const CURRENCY = {
  $: "dollar", "us$": "dollar", usd: "dollar", dollar: "dollar", dollars: "dollar",
  "₹": "rupee", rs: "rupee", inr: "rupee", rupee: "rupee", rupees: "rupee", rupaye: "rupee",
  "€": "euro", euro: "euro", euros: "euro", "£": "pound", pound: "pound", pounds: "pound",
};

const DIGITS = new RegExp(
  "(?<![A-Za-z0-9.])" +
  "(?:(US\\$|Rs\\.?|INR|USD|[$₹€£])\\s?)?" +
  "(\\d+(?:,\\d+)*(?:\\.\\d+)?)" +
  "(?:\\s?(mn|bn|tn|trn)\\b|(k|m|b)\\b|[\\s-]?((?:" + Object.keys(SCALES).join("|") + ")\\b(?:\\s+(?:crores?|cr)\\b)?))?" +
  "(?:\\s?(" + PERCENT + ")(?![A-Za-z]))?" +
  "(?:[\\s-](dollars?|rupees?|rupaye|euros?|pounds?)\\b)?",
  "gi"
);

const SMALL = {};
("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen " +
  "fifteen sixteen seventeen eighteen nineteen").split(" ").forEach((w, i) => (SMALL[w] = i));
"twenty thirty forty fifty sixty seventy eighty ninety".split(" ")
  .forEach((w, i) => (SMALL[w] = (i + 2) * 10));

// Hindi number words we ask the writer to turn into digits, so they can be checked.
const HINDI_NUMBERS =
  /\b(gyarah|barah|pandrah|pachees|chalis|chaalis|pachas|pachaas|sattar|assi|nabbe|sau|hazaar|hazar|lakh|crore)\b/gi;

function digitNumbers(text) {
  const found = [...text.matchAll(DIGITS)].map((m) => {
    const short = (m[3] ?? m[4])?.toLowerCase();
    const raw = Number(m[2].replace(/,/g, ""));
    const symbol = (m[1] ?? m[7])?.toLowerCase().replace(".", "");
    return {
      text: m[0].trim(), raw, start: m.index, end: m.index + m[0].length,
      scale: SHORT_SCALES[short] ?? (m[5] ? scaleOf(m[5]) : null),
      short: Boolean(m[4]), percent: Boolean(m[6]), currency: CURRENCY[symbol] ?? null,
    };
  });
  // "$10-15 million" and "10 to 15 percent": both ends share the unit.
  for (let i = 0; i + 1 < found.length; i++) {
    const [a, b] = [found[i], found[i + 1]];
    if (!/^\s?(-|–|to|se)\s?$/i.test(text.slice(a.end, b.start))) continue;
    if (!a.percent && b.percent) a.percent = a.inherited = true;
    if (!a.scale && b.scale) { a.scale = b.scale; a.inherited = true; }
    b.currency ??= a.currency;
    a.currency ??= b.currency;
  }
  return found.map((n) => ({ ...n, value: n.raw * (n.scale ?? 1) }));
}

function wordNumbers(text) {
  const tokens = [...text.matchAll(/[A-Za-z]+|%/g)];
  const found = [];
  for (let i = 0; i < tokens.length; i++) {
    const word = (k) => tokens[k]?.[0].toLowerCase();
    const near = (k) => /^[\s-]*$/.test(
      text.slice(tokens[k - 1].index + tokens[k - 1][0].length, tokens[k].index));
    const article = /^an?$/.test(word(i)) && SCALES[word(i + 1)];
    if (!(word(i) in SMALL) && !article) continue;
    const start = i;
    let total = 0;
    let current = article ? 1 : SMALL[word(i)];
    while (i + 1 < tokens.length && near(i + 1)) {
      const next = word(i + 1);
      if (next in SMALL && current % 100 >= 20 && current % 10 === 0 && SMALL[next] < 10) current += SMALL[next];
      else if (next in SMALL && current % 100 === 0) current += SMALL[next];
      else if (next === "hundred") current *= 100;
      else if (SCALES[next]) { total += current * SCALES[next]; current = 0; }
      else break;
      i++;
    }
    const last = tokens[i];
    const after = text.slice(last.index + last[0].length);
    found.push({
      text: text.slice(tokens[start].index, last.index + last[0].length),
      value: total + current, currency: null, spelled: true, idiom: Boolean(article),
      percent: new RegExp("^\\s?(" + PERCENT + ")(?![A-Za-z])", "i").test(after),
    });
  }
  return found;
}

/** Numbers in the source, read generously: every reasonable reading counts. */
function sourceNumbers(text) {
  const digits = digitNumbers(text);
  const extra = digits.filter((n) => n.short || n.inherited)
    .map((n) => ({ ...n, value: n.raw, percent: n.inherited ? false : n.percent }));
  return [...digits, ...extra, ...wordNumbers(text)];
}

/** Numbers in the script. Small spelled-out words ("two reasons") are ordinary speech, so skip them. */
function scriptNumbers(text) {
  return [...digitNumbers(text), ...wordNumbers(text).filter((n) => n.value > 10 && !n.idiom)];
}

const sameValue = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

function numberMatches(n, sources) {
  return sources.some((s) =>
    sameValue(s.value, n.value) && s.percent === n.percent &&
    !(s.currency && n.currency && s.currency !== n.currency));
}

function numberAdvice(n, sources) {
  const other = sources.find((s) => sameValue(s.value, n.value));
  if (other) return `The article has this figure with a different unit: "${other.text}". Use the article's unit.`;
  const close = sources
    .filter((s) => s.value > 0 && s.percent === n.percent && Math.abs(s.value - n.value) / s.value < 0.2)
    .sort((a, b) => Math.abs(a.value - n.value) - Math.abs(b.value - n.value))[0];
  if (close) return `The closest figure in the article is "${close.text}". Use that exactly, without rounding.`;
  return "Remove it, or replace it with a figure from the article.";
}

// ---------- Text matching ----------

/** Same words, ignoring capitals, spacing and curly punctuation. */
export function normalise(text) {
  return text.normalize("NFKC").toLowerCase()
    .replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―]/g, "-")
    .replace(/\s+/g, " ").trim();
}

const words = (text) =>
  normalise(text.replace(/\b(?:[A-Z]\.){2,}/g, (m) => m.replace(/\./g, "")))
    .match(/[\p{L}\p{N}]+(?:'\p{L}+)?/gu)?.map((w) => w.replace(/'s$/, "")) ?? [];

const plain = (text) => ` ${words(text).join(" ")} `;

const ALWAYS_FINE = new Set(["i", "i'm", "i've", "i'll", "i'd", "ai", "ok", "okay", "instagram"]);

/** Capitalised words that are not simply starting a sentence. */
function capitalisedWords(text) {
  const found = new Set();
  for (const m of text.matchAll(/\p{Lu}[\p{L}\p{N}]*(?:['’]\p{L}+)?/gu)) {
    if (m.index > 0 && /[\p{L}\p{N}]/u.test(text[m.index - 1])) continue;
    const before = text.slice(0, m.index).replace(/["'“‘(*\s]+$/u, (s) => (s.includes("\n") ? "\n" : ""));
    if (before === "" || /[.!?:…—–\n]$/.test(before)) continue;
    found.add(m[0]);
  }
  return [...found];
}

// ---------- The two checks ----------

const spokenOnly = (script) => script.replace(/\[[^\]]*\]/g, " ");

function numberWordCount(n) {
  if (Number.isInteger(n) && n >= 1900 && n < 2100) return n % 100 === 0 ? 2 : 3;
  const [whole, decimals] = String(n).split(".");
  let left = Number(whole);
  let count = left === 0 ? 1 : 0;
  for (const scale of [1e12, 1e9, 1e6, 1e3, 1]) {
    let part = Math.floor(left / scale);
    left %= scale;
    if (!part) continue;
    if (scale > 1) count++;
    if (part >= 100) { count += 2; part %= 100; }
    if (part > 20 && part % 10) count += 2;
    else if (part) count++;
  }
  return count + (decimals ? 1 + decimals.length : 0);
}

/** Estimated speaking time: words at your pace, plus a short pause for punctuation. */
export function estimateDuration(script, { maxSeconds = 45, wordsPerMinute = 150 } = {}) {
  const spoken = spokenOnly(script);
  let count = 0;
  const rest = spoken.replace(DIGITS, (m, symbol, digits, short, letter, scale, percent, unit) => {
    count += numberWordCount(Number(digits.replace(/,/g, "")));
    count += [symbol && !unit, short, letter, ...(scale?.split(/\s+/) ?? []), percent, unit].filter(Boolean).length;
    return " ";
  });
  count += rest.match(/[\p{L}\p{N}]+(?:['’]\p{L}+)*/gu)?.length ?? 0;

  const longPauses = spoken.match(/[.!?…]+(?=\s|$)|\n+/g)?.length ?? 0;
  const shortPauses = spoken.match(/[,;:—–](?=\s|$)/g)?.length ?? 0;
  const seconds = Math.round((count / wordsPerMinute) * 60 + longPauses * 0.35 + shortPauses * 0.15);
  const minSeconds = maxSeconds - 10;
  const perWord = count ? seconds / count : 60 / wordsPerMinute;

  const result = { passed: seconds >= minSeconds && seconds <= maxSeconds, seconds, spoken_words: count,
    allowed_seconds: `${minSeconds} to ${maxSeconds}` };
  if (seconds > maxSeconds) {
    result.fix = `Too long. Cut about ${Math.ceil((seconds - maxSeconds + 2) / perWord)} words.`;
  } else if (seconds < minSeconds) {
    result.fix = `Too short. Add about ${Math.ceil((minSeconds - seconds + 2) / perWord)} words, using facts from the article.`;
  }
  return result;
}

/** Every number, name, quotation and listed claim must trace back to the article. */
export function checkClaims(script, claims, names, articleText) {
  const problems = [];
  const add = (type, text, fix) => problems.push({ type, text, fix });
  const spoken = spokenOnly(script);
  const source = sourceNumbers(articleText);
  const articlePlain = plain(articleText);

  const numbers = scriptNumbers(spoken);
  const claimed = claims.flatMap((c) => sourceNumbers(c.claim));
  for (const n of numbers) {
    if (!numberMatches(n, source)) add("number not in article", n.text, numberAdvice(n, source));
    else if (!claimed.some((c) => sameValue(c.value, n.value))) {
      add("number without a claim", n.text, "Add a claim that contains this number, with the article sentence it came from.");
    }
  }
  const leftover = spoken.replace(DIGITS, " ").match(HINDI_NUMBERS) ?? [];
  for (const w of new Set(leftover.map((w) => w.toLowerCase()))) {
    add("number written as a word", w, "Write the number in digits (for example 50 lakh) so it can be checked.");
  }

  const inArticle = (word) => {
    const w = words(word)[0] ?? "";
    return !w || ALWAYS_FINE.has(w) || [w, w.replace(/s$/, ""), w + "s"].some((v) => articlePlain.includes(` ${v} `));
  };
  const scriptPlain = plain(spoken);
  const usedNames = names.filter((n) => scriptPlain.includes(plain(n)));
  const badNames = new Set(usedNames.filter((n) => !articlePlain.includes(plain(n)) && !ALWAYS_FINE.has(plain(n).trim())));
  const covered = plain([...badNames].join(" "));
  const capitals = capitalisedWords(spoken);
  for (const w of capitals) {
    if (!inArticle(w) && !covered.includes(plain(w))) badNames.add(w);
  }
  for (const n of badNames) {
    add("name not in article", n, "Use the name as the article writes it, or remove it. If it isn't a name, write it in lowercase.");
  }

  const quotes = [...spoken.matchAll(/["“]([^"”\n]+)["”]/g)].map((m) => m[1]).filter((q) => words(q).length > 1);
  for (const q of quotes) {
    if (!articlePlain.includes(plain(q))) {
      add("quotation not in article", q, "Quote the article's exact words, or drop the quotation marks and paraphrase.");
    }
  }

  if (!claims.length) add("no claims listed", "", "List every fact the script states, each with the exact article sentence behind it.");
  for (const c of claims) {
    if (words(c.source_quote).length < 4 || !articlePlain.includes(plain(c.source_quote))) {
      add("source quote not in article", c.source_quote, `Copy the exact words from the article that support "${c.claim}", at least 4 words. If nothing supports it, cut the claim.`);
      continue;
    }
    const backing = sourceNumbers(c.source_quote);
    for (const n of scriptNumbers(c.claim)) {
      if (!numberMatches(n, backing)) {
        add("quote doesn't support claim", c.claim, `The quote you gave doesn't contain ${n.text}. Quote the sentence that does.`);
      }
    }
  }

  return { passed: problems.length === 0, problems,
    checked: { numbers: numbers.length, names: usedNames.length + capitals.filter((w) => !plain(usedNames.join(" ")).includes(plain(w))).length, quotations: quotes.length, claims: claims.length } };
}
