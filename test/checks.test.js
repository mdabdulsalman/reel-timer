import assert from "node:assert/strict";
import { test } from "node:test";
import { checkClaims, estimateDuration } from "../src/checks.js";
import { ARTICLE } from "./article.js";

const CLAIM = { claim: "The site has 120 robots", source_quote: "warehouse in Pune run by 120 robots" };
const check = (script, claims = [CLAIM], names = []) => checkClaims(script, claims, names, ARTICLE);
const types = (result) => result.problems.map((p) => p.type);
// Checks the script's numbers alone: each is listed as a claim, so only a mismatch with the article can fail.
const numberProblems = (script) =>
  check(script, [{ ...CLAIM, claim: script }]).problems.filter((p) => p.type === "number not in article").map((p) => p.text);

test("a script that matches the article passes", () => {
  const result = check("Pune mein ek warehouse hai jahan 120 robots kaam karte hain.");
  assert.deepEqual(result.problems, []);
  assert.equal(result.passed, true);
});

test("numbers match across formats", () => {
  for (const ok of ["40,000 square foot", "40000 square foot", "40 thousand square foot", "$4.87 million", "4.87 million dollars",
    "48.7 lakh dollars", "12% kam", "12 pratishat kam", "50 minute", "fifty minute", "10 se 15 log", "March 2027",
    "10 crore", "100 million rupees", "₹10 crore", "2 aur warehouses"]) {
    assert.deepEqual(numberProblems(ok), [], ok);
  }
});

test("Indian and shortened units work", () => {
  const article = "UPI handled Rs 27.97 lakh crore, about 21.63 bn payments. Daily value was Rs 90,217 crore. A firm spent Rs 500 cr and 3 trn yen.";
  const source = { claim: "UPI handled Rs 27.97 lakh crore", source_quote: "UPI handled Rs 27.97 lakh crore" };
  const failing = (script) => checkClaims(script, [source, { ...source, claim: script }], [], article).problems
    .filter((p) => /not in article|as a word/.test(p.type)).map((p) => p.text);
  for (const ok of ["₹27.97 lakh crore", "27.97 trillion rupees... matlab 27.97 lakh crore", "2163 crore payments", "21.63 billion", "90,217 crore", "500 crore", "3 trillion"]) {
    assert.deepEqual(failing(ok), [], ok);
  }
  for (const bad of ["27.97 lakh", "27.97 crore", "28 lakh crore", "₹90,217 lakh"]) assert.equal(failing(bad).length, 1, bad);
  assert.equal(estimateDuration("27.97 lakh crore").spoken_words, 7); // twenty seven point nine seven lakh crore
});

test("wrong, rounded and mis-unit numbers are caught", () => {
  for (const bad of ["130 robots", "$5 million", "4.87 billion", "12 robots", "120%", "2028 tak", "ninety minute", "₹4.87 million", "15 crore"]) {
    assert.equal(numberProblems(bad).length, 1, bad);
  }
  assert.match(check("$5 million lage").problems[0].fix, /\$4\.87 million/);
});

test("small spelled-out words are ordinary speech", () => {
  assert.deepEqual(numberProblems("Do reasons hain, one simple aur two complicated. A million times suna hai."), []);
});

test("Hindi number words must become digits", () => {
  assert.ok(types(check("Pachaas hazaar log")).includes("number written as a word"));
  assert.ok(!types(check("10 crore rupees")).includes("number written as a word"));
});

test("a number needs a claim, and the claim's quote must contain it", () => {
  assert.deepEqual(types(check("120 robots, 18 minute")), ["number without a claim"]);
  const wrongQuote = { claim: "Packing takes 18 minutes", source_quote: "Lakeside employs 85 people at the site" };
  assert.deepEqual(types(check("18 minute lagte hain", [wrongQuote])), ["quote doesn't support claim"]);
});

test("names must be in the article", () => {
  assert.deepEqual(check("Yeh Meera Joshi ka idea tha, Amazon ka nahi.", [CLAIM], ["Meera Joshi", "Amazon"]).problems.map((p) => p.text), ["Amazon"]);
  // Caught even when the model doesn't list the name.
  assert.deepEqual(check("Aur phir Flipkart bhi aa gaya.").problems.map((p) => p.text), ["Flipkart"]);
  // A name at the start of a sentence is caught through the names list.
  assert.deepEqual(check("Flipkart bhi aa gaya.", [CLAIM], ["Flipkart"]).problems.map((p) => p.text), ["Flipkart"]);
  // Sentence starts and possessives are fine.
  assert.equal(check("Socho zara. Kya Pune's warehouse alag hai? Haan!\nBilkul alag.").passed, true);
});

test("quotations and source quotes must be exact", () => {
  assert.equal(check("Unhone bola: “people to make the decisions”").passed, true);
  assert.deepEqual(types(check('Unhone bola: "robots will replace everyone"')), ["quotation not in article"]);
  assert.deepEqual(types(check("Robots aa gaye.", [{ claim: "Robots arrived", source_quote: "robots have replaced the workers" }])), ["source quote not in article"]);
  assert.deepEqual(types(check("Robots aa gaye.", [])), ["no claims listed"]);
});

test("duration follows word count, pace and pauses", () => {
  const words = (n) => Array(n).fill("shabd").join(" ");
  assert.equal(estimateDuration(words(100), { wordsPerMinute: 150 }).seconds, 40);
  assert.equal(estimateDuration(words(100), { wordsPerMinute: 200 }).seconds, 30);
  assert.ok(estimateDuration(words(100) + ". Haan. Nahi. Theek.").seconds > 41);
  assert.equal(estimateDuration("$4.87 million").spoken_words, 6); // four point eight seven million dollars
  assert.equal(estimateDuration("2027").spoken_words, 3); // twenty twenty seven
  assert.equal(estimateDuration("[pause] theek hai").spoken_words, 2);
});

test("the cut or add advice brings the script inside the window", () => {
  for (const n of [20, 60, 150, 220]) {
    const first = estimateDuration(Array(n).fill("shabd").join(" "));
    const change = Number(first.fix.match(/about (\d+)/)[1]) * (n > 110 ? -1 : 1);
    assert.equal(estimateDuration(Array(n + change).fill("shabd").join(" ")).passed, true, `${n} words`);
  }
});
