# AI Code Review Bot

An AI code review bot in which **two AI agents review code against a checklist of 13 criteria and argue about their findings**. A human reviewer responds, the bot reviews again, and after the author changes the code it scores the code and states whether it is acceptable.

Final project, Braude College of Engineering
**Advisor:** Natali Levi
**Team:** Shon Verbitsky, Liraz Tobul

---

## How it works

1. **Upload:** the reviewer provides the code (a local folder or a repository link).
2. **Review:** two AI agents review the code against each of the 13 criteria. Every finding has a file, a line and a severity level (high, medium or low).
3. **Argue:** the agents argue about each criterion until they agree or reach the limit of 3 rounds. If they do not agree, the bot shows both positions and marks the criterion as "not agreed".
4. **Response:** the reviewer reads the results and writes a response and input in a text box.
5. **Second review:** the bot reviews again, taking the reviewer's response and input into account.
6. **Re-check:** after the author changes the code, the bot reviews the changed code, gives a score before and after, and states whether the code is acceptable.

The bot only reviews the code. It never changes it.

This is the full design. Not every step is built yet; see [Project status](#project-status).

## The 13 review criteria

| # | Criterion | What is checked |
|---|-----------|-----------------|
| 1 | Implementation | Does the code do what is required? |
| 2 | Efficiency | Can the efficiency of the code be improved, and how? |
| 3 | Simplicity | Can the code be simplified, and how? |
| 4 | Modularity | Is the code modular enough (files, functions and classes)? |
| 5 | Bugs and errors | Are there cases where the code does not behave as expected? |
| 6 | Error handling | Are user errors reported, is error catching used, are testing and debugging convenient, are the messages clear and friendly? |
| 7 | Testing | Are there tests that could be added? |
| 8 | Usability | Is the interface useful, and does the system make users want to keep using it? |
| 9 | Documentation | Is the code documented? |
| 10 | Ethics and transparency | Is user data used in a way that violates privacy, is the algorithm's behavior explained, is there algorithmic bias? |
| 11 | Security | Is security information (user names, passwords) exposed? |
| 12 | Performance | Can a future change in the code harm performance, and how can it be improved? |
| 13 | Readability | Is the code easy to understand, which parts are unclear, and how can it be improved? |

The criteria follow the code review checklist of Michaela Greiler, as adapted in the code review assignment of the Cloud Computing course.

## Project status

Work in progress. This repository started from a basic code review system and is being extended.

Built:

- [x] Load code from a GitHub link (a whole repository or one folder on a branch)
- [x] Upload of a local project folder, filtered in the browser before anything is sent
- [x] Two AI agents review the code against the 13 criteria; every finding has a file, a line and a severity
- [x] The agents argue about each criterion for up to 3 rounds; a criterion they do not agree on is marked "not agreed" and both positions and scores are kept
- [x] A score from 1 to 5 per criterion, based on a written rubric
- [x] Duplicate findings from the two agents are merged into one
- [x] Reviewer response (a general text and notes per criterion) and a second review in which the same two agents review again, taking the response into account, and argue again with the same rules
- [x] A final summary and an overall score built by the server from the results (not written by an AI)
- [x] Web interface: the review per criterion with the agents' argument, the response box and the final review
- [x] A mock mode (`MOCK_AI=1`) that works without Gemini, and a command-line script to run a review

Not built yet:

- [ ] Score before and after the author's changes
- [ ] Review of the changed code only
- [ ] Splitting very large code into parts (large repositories are only partly reviewed; see [Known limitations](#known-limitations))

The Socratic chat, the requirements check and the lecturer dashboard from the base system are still in the code but hidden from the interface.

The exact data the server sends to the client is described in [CONTRACT.md](CONTRACT.md).

## Tech stack

| Part | Technology |
|------|------------|
| Server | Node.js, Express |
| Client | React, Vite |
| Database | MongoDB |
| AI | Google Gemini API |
| Authentication | Clerk |

This is the stack of the base system and it may change as the project develops.

## Getting started

**Requirements:** Node.js, a MongoDB database, a Gemini API key, a GitHub token and Clerk keys.

**Server**

```bash
cd server
npm install
copy .env.example .env
npm start
```

Fill in `.env` with your own values before running `npm start` (it runs `node index.js`):

| Variable | What it is for |
|----------|----------------|
| `MONGODB_URI` | MongoDB connection string. |
| `PORT` | Server port (default 5000). |
| `CLIENT_URL` | Address(es) of the client, comma-separated, allowed by CORS (default `http://localhost:5173`). |
| `CLERK_SECRET_KEY` | Clerk server key. |
| `CLERK_PUBLISHABLE_KEY` | **Required.** Clerk publishable key (`pk_test_...`). Clerk's server library reads it; use the same value as `VITE_CLERK_PUBLISHABLE_KEY` in `client/.env`. |
| `ADMIN_EMAIL` | First lecturer allowed into the lecturer dashboard (hidden for now). |
| `GEMINI_API_KEY` | One Gemini API key. |
| `GEMINI_API_KEYS` | Several Gemini keys, comma-separated, for failover. **If you use only one key, leave `GEMINI_API_KEYS` empty** and put the key in `GEMINI_API_KEY`: when `GEMINI_API_KEYS` has any value, the server uses it and ignores `GEMINI_API_KEY`, so the placeholder from `.env.example` would be used as keys. |
| `GEMINI_MODEL` | Gemini model for the review agents and the second review. Empty means `gemini-3.5-flash-lite`. |
| `GEMINI_FALLBACK_MODEL` | Optional. Another Gemini model, used only when the main model stays overloaded (5xx, usually 503) after the retries. Empty means no fallback. |
| `GITHUB_TOKEN` | Optional. Raises GitHub's rate limit for reading repositories. |
| `MOCK_AI` | Set to `1` to use built-in fake AI answers instead of Gemini (no key or quota needed; GitHub and MongoDB are still used). Leave it out for real reviews. |
| `MAX_CODE_CHARS_PER_AGENT` | Optional. How many characters of code each agent receives (default 400000). |
| `MAX_REVIEWS_PER_PROJECT_PER_DAY` | Optional. How many reviews (first and second together) one project may run in any 24 hours (default 10; `0` = no limit). Only one review per project can run at a time. |

To start the server in mock mode from PowerShell:

```powershell
cd server
$env:MOCK_AI="1"; npm start
```

**Client**

```bash
cd client
npm install
copy .env.example .env
npm run dev
```

Fill in `client/.env`:

| Variable | What it is for |
|----------|----------------|
| `VITE_API_URL` | Address of the server (default `http://localhost:5000`). |
| `VITE_CLERK_PUBLISHABLE_KEY` | Clerk publishable key (`pk_test_...`), the same value as `CLERK_PUBLISHABLE_KEY` in `server/.env`. |

> Never commit the `.env` file. It is listed in `.gitignore`.

## Reviewing a local folder

On the start screen choose **Local folder** and pick the project folder. The browser filters the files before anything is sent:

- Only code files are sent. Whole folders named `node_modules`, `.git`, `dist` or `build` are skipped, and so are lock files, minified files, source maps and `.json` files other than `package.json`.
- Limits: 200 KB per file, 300 files, and 5 MB in total. Code files over a limit are listed before you start and again in the review result.

The server checks the same rules again. The uploaded code is stored in MongoDB, separately from the review, until the project is deleted. The folder on your computer is never changed.

## Try a review from the command line

`server/scripts/try-review.js` runs the two-agent review, and optionally the second review, on a GitHub repository and prints a table per criterion. It does not need MongoDB or the client. Run it from the `server` folder so it reads `server/.env`:

```powershell
cd server
$env:MOCK_AI="1"; node scripts/try-review.js https://github.com/user/repo
node scripts/try-review.js https://github.com/user/repo --response "Tests were out of scope" --note "Testing=Not required" --out result.json
```

| Option | Meaning |
|--------|---------|
| `--response "<text>"` | General reviewer response; runs the second review. |
| `--note "<Criterion>=<text>"` | A note on one criterion; can be repeated; runs the second review. |
| `--max-files <n>` | How many files to review (default 100, as in the web app). |
| `--out <file>` | Writes the full result as JSON to this file. |

> Without `MOCK_AI=1` the script makes real Gemini calls: usually 4 to 6 for the review (only 2 if the agents agree on everything in the first round), and another 2 to 6 for the second review, plus one more for every malformed AI answer. A full run with `--response` or `--note` can therefore make 12 calls or more.

## Running the tests

The tests use Node's built-in test runner. They need no keys and no `.env` file, and they do not connect to the internet, Gemini, MongoDB, GitHub or Clerk: Gemini, GitHub and the database are replaced by stubs or by `MOCK_AI`, and the server tests never read `server/.env`.

```powershell
cd server
npm install
npm test

cd ..\client
npm install
npm test
```

- **Server** (`server/tests/`): the agreement rule and final rating, the second review and the evidence rules, file selection and whole-file packing, folder upload, Gemini key and model failover, the cost guard, the `/analyze` and `/second-review` routes (on a local port), and a check that the examples and constants in `CONTRACT.md` match the code.
- **Client** (next to the code in `client/src/`): the folder filter and the start screen, the PDF skipped-files section, and the review components rendered to HTML (buttons disabled during a review, the skipped-files notice, the final review and the evidence labels). The render test uses `reviewUi.fixture.json`, saved server output.

## Known limitations

- **Large repositories are only partly reviewed.** Files are ordered by priority: source code first, then HTML/CSS, then `package.json`, and tests after the code they test. At most 100 files are used, and each agent receives at most 400,000 characters of code (`MAX_CODE_CHARS_PER_AGENT`). Only whole files that fit are reviewed; a file is never cut in the middle. Every code file that was not reviewed is listed in the review result and shown in a warning in the web app. Other file types (for example Markdown or C#), lock files, minified files, source maps, `.json` files other than `package.json`, and everything inside folders named `node_modules`, `.git`, `dist` or `build` are skipped. Splitting large code into parts is not built yet.
- **Uploaded folders are a snapshot.** After the code changes, upload the folder again. The hidden chat and requirements check work only with GitHub projects.
- **Review quality is not validated yet.** The agents' findings and scores have not been compared with reviews written by people.
- **Gemini free-tier limits.** A real review makes several Gemini calls in a row, so it can take minutes and quickly uses up a free-tier quota. The first review and the second review each make 2 to 6 calls, so a full session can make 12 calls or more, and the second review sends the whole code again. When a key is rate-limited (429), the server stops using that key for one hour; with a single key, AI requests fail during that hour. When Gemini is overloaded (5xx), the server retries the same key up to 3 times (about 17 seconds in total) and then, if `GEMINI_FALLBACK_MODEL` is set, tries that model; otherwise it fails the request with 503. The next request tries the main model again. The server also limits AI requests to 40 per 15 minutes per network address.
