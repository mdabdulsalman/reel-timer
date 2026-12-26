# Reel Timer

A Chrome extension with an AI agent inside. It turns the article you're reading into a Hinglish reel script, times it, checks its facts against the article, and rewrites it until both checks pass.

An LLM can't do this alone: it guesses how long a script takes to say, and it can add facts that aren't in the source. Here, plain code measures both, and the agent can't save a script that fails.

## Set up

1. Get a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey).
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose this folder.
4. Pin Reel Timer to the toolbar.
5. Open an article and click the Reel Timer icon.
6. Paste your key in **Settings** and save.
7. Click **Write the script**.

If you move to a different article, click the toolbar icon again. That click is what lets the extension read the tab.

## How the agent works

```
LLM decides -> tool runs -> result goes back -> LLM decides again
```

Every LLM call carries the whole conversation so far. The panel shows each reason, tool call and result as it happens. A run stops after 16 LLM calls at most.

| Tool | What it does | Example of an error it returns |
|---|---|---|
| `read_article` | Reads the article in the open tab, or pasted text | "Only 12 words of article text were found, and at least 60 are needed." |
| `estimate_duration` | Works out the speaking time from word count, spoken numbers, pauses and your pace | "No article has been read yet. Call read_article first." |
| `check_claims` | Looks up every number, name, quotation and listed claim in the article | "Bad arguments for check_claims: arguments is missing "claims"" |
| `save_script` | Saves the script, but only if that exact version passed both checks | "Not saved. This exact script has not passed check_claims." |

## Example runs

| Example | Tools the agent used | Log |
|---|---|---|
| [Walmart's boxes are too tall for its robots](https://www.supplychain247.com/article/walmart-warehouse-automation-packaging-robot-costs/robotics), 45 seconds | `read_article` x1, `estimate_duration` x3, `check_claims` x2, `save_script` x1 | [Full log](logs/walmart-robots.md) |
| [UPI's record November](https://www.freepressjournal.in/business/upi-hits-record-824-million-daily-transactions-in-november), 45 seconds | `read_article` x1, `estimate_duration` x6, `check_claims` x6, `save_script` x1 | [Full log](logs/upi-november-2026.md) |

### Walmart: 8 LLM calls

1. The first draft ran 47 seconds, so `estimate_duration` rejected it. The agent cut it to 42.
2. `check_claims` caught "20 saal" (20 years). The article says "more than two decades".
3. The agent corrected the line. The script passed both checks at 44 seconds and was saved.

### UPI: 15 LLM calls

1. The first draft ran 51 seconds, so `estimate_duration` rejected it. The agent cut it to 44.
2. `check_claims` then rejected five versions in a row. Some source quotes weren't the article's exact words, and the checker didn't yet understand "lakh crore".
3. The agent rewrote the script without the lakh crore figures. It passed both checks at 43 seconds and was saved.

The UPI run exposed that lakh crore gap, and it has since been fixed in `src/checks.js` with a test.

Both logs are complete except for the articles' own text, which is shortened with a link to the original.

## What the checks can miss

- The time is an estimate. Read a script aloud once and adjust **Speaking pace** in Settings to match your voice.
- Numbers, names and quotations are checked by code. A false statement with none of those is only checked if the agent lists it as a claim.
- The code confirms that a source quote is really in the article. It can't judge whether the quote's meaning fully supports the claim, so read the claims list before recording.
- It can't spot exaggeration or lost detail. The UPI script says "all" records were broken, but the article only reports records for average daily volume and value. The Walmart script says about 200 buildings are changing, but the article says most of them are.
- Some pages mix other headlines in with the article. A number from one of those headlines would count as being in the article.

## Privacy

Your API key and saved scripts stay in this browser. The article text and drafts are sent to Google's Gemini API. The key is never written to a log.

## Code

| File | Job |
|---|---|
| `src/agent.js` | The agent loop and system prompt |
| `src/tools.js` | The four tools, their schemas and error messages |
| `src/checks.js` | Timing and fact checks, with no LLM |
| `src/gemini.js` | The Gemini request, with rate-limit retries |
| `src/log.js` | The Markdown log |
| `panel.js` | The side panel |
| `background.js` | Opens the panel when the toolbar icon is clicked |

Run the tests with Node 22 or later: `npm test`
