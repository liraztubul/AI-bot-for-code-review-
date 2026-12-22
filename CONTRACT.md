# Server–Client Contract: Code Review Bot

This document describes exactly what the server sends and accepts for the two-agent review, so the client can be built and tested against it. It is derived from the code in `server/` (routes, services and models). If the code and this document ever disagree, the code wins. Please report the difference so this file can be fixed.

Source files: `server/routes/analysis.js`, `server/services/review.js`, `server/services/agents.js`, `server/services/secondReview.js`, `server/services/rubric.js`, `server/services/codeFiles.js`, `server/models/Project.js`, `server/middleware/rateLimit.js`, `server/index.js`.

---

## 1. Basics

- Base path: `/api/projects` (for example `http://localhost:5000/api/projects`). The port comes from `PORT` and defaults to 5000.
- Requests and responses are JSON. Every error from the two endpoints below is JSON of the form `{ "error": "<message>" }`, except the two cases in the next point.
- **Every request needs an allowed `Origin` header.** The CORS check in `server/index.js` rejects requests with no `Origin` (curl, Postman, scripts) and requests from origins that are not allowed. The allowed origins are the comma-separated list in `CLIENT_URL` (default `http://localhost:5173`) and any origin ending in `.vercel.app`. A rejected request gets **HTTP 500 with an HTML error page**, not JSON. When testing with curl, add for example `-H "Origin: http://localhost:5173"`.
- A body that is not valid JSON (with `Content-Type: application/json`) gets **HTTP 400 with an HTML error page** from Express.
- No login is needed for these endpoints.

### How a review session starts

A project must exist before it can be reviewed. It is created by `POST /api/projects/upload` as `multipart/form-data`: `githubUrl` is required, and the `requirementsDoc` file is optional. It returns `201 { "message": "Project uploaded successfully", "projectId": "<id>" }`. Without `githubUrl` it returns `400 { "error": "GitHub URL is required." }`.

**Local folder.** `POST /api/projects/upload-folder` creates a project from a folder on the reviewer's computer. It is `multipart/form-data` with one text field, `folder`, holding JSON: `{ "folderName": "my-app", "files": [{ "path": "src/app.js", "content": "..." }], "skippedFiles": [{ "path": "src/big.js", "reason": "file_too_large" }] }`. Paths are relative to the folder, with `/`. It returns `201 { "message": "Folder uploaded successfully", "projectId": "<id>" }`. The browser filters the files first and the server applies the same filter and limits again (see [section 8](#8-what-code-is-reviewed-truncation)).

| Status | Body `error` | When |
|--------|--------------|------|
| 400 | `The folder data is missing or not valid.` | No `folder` field, invalid JSON, or a field of the wrong type. |
| 400 | `The folder contains an invalid file path.` | A path that is empty, absolute, duplicated, also used as a folder by another file, longer than 1024 characters, more than 100 parts deep, or contains `\`, `.` or `..` parts. |
| 400 | `No reviewable code files found in this folder.` | Nothing is left after the filter and the limits. |
| 413 | `The folder is too large to upload.` | The `folder` field is larger than 12 MB, or lists more than 50,000 skipped files. |
| 429 | `Too many uploads from this network. Please wait a few minutes and try again.` | More than 30 folder uploads in 15 minutes from one IP. |

After that, the file endpoints, `analyze` and `second-review` work the same for both kinds of project. The file endpoints keep their `/github/` address. The hidden chat and requirements check work only with GitHub projects.

`githubUrl` may point at a whole repository (`https://github.com/user/repo`) or at a folder on a branch (`https://github.com/user/repo/tree/<branch>/<folder>`).

---

## 2. The 13 criteria

Results always come in this order, and these names are exact. The server also accepts them in any letter case in input.

| # | Name |
|---|------|
| 1 | Implementation |
| 2 | Efficiency |
| 3 | Simplicity |
| 4 | Modularity |
| 5 | Bugs and errors |
| 6 | Error handling |
| 7 | Testing |
| 8 | Usability |
| 9 | Documentation |
| 10 | Ethics and transparency |
| 11 | Security |
| 12 | Performance |
| 13 | Readability |

**Scores** are integers from 1 to 5:

| Score | Meaning |
|-------|---------|
| 1 | Serious problems: the criterion is badly violated, with high-severity issues that must be fixed. |
| 2 | Major problems: several significant issues, or one high-severity issue. |
| 3 | Acceptable: works, but with clear medium-severity issues worth fixing. |
| 4 | Good: only minor, low-severity issues. |
| 5 | No real issues: nothing meaningful to fix for this criterion. |

**Severity** of a finding is one of `"high"`, `"medium"` or `"low"`.

The two agents are `agent1` (display name "Strict Reviewer") and `agent2` (display name "Skeptic").

---

## 3. `POST /api/projects/:projectId/analyze` (first review)

**Purpose:** two AI agents review the project's code against the 13 criteria and then argue about their findings, for at most 3 rounds. The result replaces any earlier review of this project.

**Request:** no body.

**What the server does, in order:**

1. Loads the project (404 if it does not exist).
2. Resolves the GitHub URL to a branch, using the repository's default branch if the URL names none, and fetches the file tree.
3. Picks up to 100 code files in priority order and downloads them, then keeps the whole files that fit the size limit (see [section 8](#8-what-code-is-reviewed-truncation)). Every code file left out is listed in `argumentLog.skippedFiles`.
4. Runs the review: 2 to 6 Gemini calls in sequence, plus one retry for each malformed AI reply.
5. Saves `analysisResults` and `argumentLog`, and **resets `reviewerResponse` and `secondReview` to `null`**.
6. Sends the socket event `projectUpdated` (see [section 7](#7-socket-event-projectupdated)).

**Response `200`:** `{ "analysisResults": [...], "argumentLog": {...} }`.
- `analysisResults` is an array of **exactly 13** [criterion results](#4-criterion-result), in the order of section 2.
- `argumentLog` is the run summary saved on the project, including which files were and were not reviewed (see [section 9](#9-project-fields)).
- **Changed:** this response used to be the bare array. The current client accepts both forms.

Example of `analysisResults`. The real array has 13 items; two are shown here. *Performance* was agreed in round 1. *Security* stayed in dispute for all 3 rounds.

<!-- example:analyze-response -->
```json
[
  {
    "category": "Performance",
    "rating": 4,
    "reasoning": "Strict Reviewer: No blocking calls or obviously expensive queries on the request path.\nSkeptic: Nothing found that would slow the app down at the expected scale.",
    "offendingFile": null,
    "offendingLine": null,
    "severity": null,
    "status": "agreed",
    "scores": { "agent1": 4, "agent2": 5 },
    "findings": [],
    "rounds": [
      {
        "round": 1,
        "agent1": { "category": "Performance", "rating": 4, "reasoning": "No blocking calls or obviously expensive queries on the request path.", "findings": [] },
        "agent2": { "category": "Performance", "rating": 5, "reasoning": "Nothing found that would slow the app down at the expected scale.", "findings": [] }
      }
    ]
  },
  {
    "category": "Security",
    "rating": 2,
    "reasoning": "Strict Reviewer: A failed cast still throws an unhandled error; the input should be validated first.\nSkeptic: Still not an injection risk at this line.",
    "offendingFile": "server/routes/users.js",
    "offendingLine": 42,
    "severity": "high",
    "status": "not_agreed",
    "scores": { "agent1": 2, "agent2": 3 },
    "findings": [
      {
        "id": "agent1-r1-1",
        "file": "server/routes/users.js",
        "line": 42,
        "severity": "high",
        "description": "The user id from req.params goes into the query without validation, which allows NoSQL injection.",
        "raisedBy": ["agent1"],
        "otherDecision": "reject"
      }
    ],
    "rounds": [
      {
        "round": 1,
        "agent1": {
          "category": "Security",
          "rating": 2,
          "reasoning": "The user id from the URL reaches the database query without any validation.",
          "findings": [
            { "id": "agent1-r1-1", "file": "server/routes/users.js", "line": 42, "severity": "high", "description": "The user id from req.params goes into the query without validation, which allows NoSQL injection." }
          ]
        },
        "agent2": { "category": "Security", "rating": 4, "reasoning": "No secrets in the code and inputs look safe.", "findings": [] }
      },
      {
        "round": 2,
        "agent1": {
          "category": "Security",
          "rating": 2,
          "reasoning": "I keep this finding: the value is never checked before use.",
          "findings": [
            { "id": "agent1-r1-1", "file": "server/routes/users.js", "line": 42, "severity": "high", "description": "The user id from req.params goes into the query without validation, which allows NoSQL injection." }
          ],
          "agree": false,
          "responses": []
        },
        "agent2": {
          "category": "Security",
          "rating": 3,
          "reasoning": "Lowered to 3 for missing validation in general, but the cited line is not an injection.",
          "findings": [],
          "agree": false,
          "responses": [
            { "findingId": "agent1-r1-1", "decision": "reject", "reason": "Mongoose casts the id to an ObjectId before the query, so the input cannot change the query." }
          ]
        }
      },
      {
        "round": 3,
        "agent1": {
          "category": "Security",
          "rating": 2,
          "reasoning": "A failed cast still throws an unhandled error; the input should be validated first.",
          "findings": [
            { "id": "agent1-r1-1", "file": "server/routes/users.js", "line": 42, "severity": "high", "description": "The user id from req.params goes into the query without validation, which allows NoSQL injection." }
          ],
          "agree": false,
          "responses": []
        },
        "agent2": {
          "category": "Security",
          "rating": 3,
          "reasoning": "Still not an injection risk at this line.",
          "findings": [],
          "agree": false,
          "responses": [
            { "findingId": "agent1-r1-1", "decision": "reject", "reason": "The cast happens before the query, as in round 2." }
          ]
        }
      }
    ]
  }
]
```

**Errors:**

| Status | Body `error` | When |
|--------|--------------|------|
| 400 | `Invalid GitHub URL` | The project's `githubUrl` cannot be parsed as a GitHub repository URL. |
| 400 | `No reviewable code files found in this repository.` | No file passed the filter, or none could be downloaded. |
| 400 | `No code file fits the review size limit of <N> characters (MAX_CODE_CHARS_PER_AGENT), so nothing could be reviewed.` | Every downloaded file is larger than the size limit on its own. No Gemini call is made. |
| 404 | `Project not found` | No project with this id. |
| 404, 403, 429 or another GitHub status | `Failed to fetch repo info` / `Failed to fetch repo tree` | GitHub refused the request (repository missing or private, GitHub rate limit, …). The HTTP status is GitHub's status. |
| 409 | `A review is already running for this project (started <ISO time>). Wait for it to finish, then try again.` | Another `analyze` or `second-review` for the same project is still running (see [Cost guard](#cost-guard)). |
| 429 | `Too many AI requests from this network. Please wait a few minutes and try again.` | Rate limit (see below). Also sends a `Retry-After` header in seconds. |
| 429 | `This project has reached its limit of <N> reviews in 24 hours (MAX_REVIEWS_PER_PROJECT_PER_DAY). The next review is possible after <ISO time>.` | The project's daily review limit (see [Cost guard](#cost-guard)). Also sends `Retry-After` in seconds. |
| 502 | `The AI returned an unexpected response. Please try again.` | An agent returned invalid JSON, or JSON without all 13 criteria or without a rating, twice in a row. |
| 503 | `The AI model is currently experiencing high demand. Please try again in a few moments.` | The error message contains "503". In practice, Gemini kept returning 5xx after the retries on every usable key, or every key is in the 60-second cooldown after 5xx errors (see the failover below). |
| any 4xx/5xx from Gemini | Gemini's own message | Gemini rejected the request with a status the key failover does not retry, for example 400, or 404 for a model name that does not exist. |
| 500 | `Failed to analyze project` | Anything else. This includes an id that is not a valid MongoDB id, and **all Gemini keys being rate-limited (429)**: that ends here as a 500, not as a 429. |

### Cost guard

Applies to `analyze` and `second-review` together (`server/services/reviewGuard.js`).

- **One review at a time per project.** While an `analyze` or a `second-review` runs for a project, any other `analyze` or `second-review` for that project gets **409** at once. Other projects are not affected.
  - The check comes after the 404 check (and, for `second-review`, after its two 400 checks), and **before anything is saved**. A rejected `second-review` therefore does not overwrite `reviewerResponse`.
  - The lock is released when the request ends, whether it succeeds or fails.
- **Daily limit per project:** at most **`MAX_REVIEWS_PER_PROJECT_PER_DAY`** reviews (default 10; `0` = no limit) in any **rolling 24 hours**.
  - First and second reviews count together.
  - A review counts when it starts. It is **not** counted if it stops before the AI is called: a GitHub error, no code files, or no file fitting the size limit.
  - A review that fails during the AI calls still counts.
  - `MOCK_AI` reviews count too.
  - When the limit is reached, the response is **429** with the time the next review is possible and a `Retry-After` header.
- **Cost log:** every review that reached the AI writes one server log line, also when it fails:

  ```
  [cost] project <id> <analyze|second-review>: <ok|failed (<code or status>)>, <n> Gemini calls, ~<chars> prompt chars (~<chars/4> tokens), <seconds>s, reviews in 24h: <used>/<max>
  ```

  The Gemini calls include JSON retries, but not the 5xx retries inside the key failover. The prompt characters are the length of every prompt sent, so a JSON retry counts twice. The token figure is a rough estimate (4 characters per token).
- **State lives in server memory:** both the lock and the counts are per server process and reset when the server restarts. With several server instances, each would have its own counts.
- **Client:** the Run button and the second-review button are both disabled while either review runs in that browser tab. The server's 409 covers other tabs and users.

### Rate limit and key failover

**Rate limit:** 40 requests per 15 minutes per client IP. The counter is **shared** between `analyze`, `second-review` and the hidden `check-requirements` endpoint. Every request counts, including ones that fail. The counter lives in server memory and resets when the server restarts. The server does not set Express `trust proxy`, so behind a reverse proxy all clients may share one counter.

**Gemini key failover** (`server/services/ai.js`):

| Gemini error | What the server does |
|--------------|----------------------|
| 5xx (for example 503 overloaded) | Retries the **same key** up to 3 times, waiting about 2, 5 and 10 seconds, so one call can take about 17 seconds longer. Each retry is logged in one line with the attempt number, the status and the wait, never the key. If the key still fails, it is not used for **60 seconds** and the next key is tried. When every key failed this way and `GEMINI_FALLBACK_MODEL` is set, that model is tried. If there is no fallback model, or it fails too, the request fails with the 503 above. With a **single key** there is no cooldown: the next request tries Gemini again at once. |
| 429 or a quota message | No retry. The key is not used for **one hour** and the next key is tried. When no key is left, the request fails with 500 as described above. With a single key, AI requests fail for that hour. |
| 403 | Same as 429: no retry, one-hour cooldown, next key. |
| Anything else (for example 400, or 404 for an unknown model) | No retry and no other key: the request fails at once with Gemini's status and message. |

The cooldowns live in server memory and reset when the server restarts. Retries and attempts with other keys are not counted in `geminiCalls`.

---

## 4. Criterion result

Each item of the `/analyze` array and of `Project.analysisResults`:

| Field | Type | Null? | Meaning |
|-------|------|-------|---------|
| `category` | string | never | One of the 13 names. |
| `rating` | integer 1–5 | never | Final score. When `agreed`: the average of the two agents' last scores, **rounded down**. When `not_agreed`: the **lower** of the two scores. Both scores stay in `scores`. |
| `reasoning` | string | never | `"Strict Reviewer: <text>\nSkeptic: <text>"` from the last round. Either text may be empty. |
| `offendingFile` | string | yes | File of the most severe finding that has a file. `null` when no finding has a file. |
| `offendingLine` | integer | yes | Line of that same finding. Can be `null` even when `offendingFile` is set. |
| `severity` | `"high"` \| `"medium"` \| `"low"` | yes | Highest severity among the findings the other agent did not reject. If every finding was rejected, the highest among all of them. `null` when there are no findings. |
| `status` | `"agreed"` \| `"not_agreed"` | never | See [agreement](#6-behaviour-rules). |
| `scores` | `{ "agent1": int, "agent2": int }` | never | Each agent's last score. Always kept, also when not agreed. |
| `findings` | array of [final findings](#final-finding) | never (can be empty) | When `agreed`: the findings the other agent did not reject. When `not_agreed`: all findings, rejected ones included. |
| `rounds` | array of [rounds](#round) | never | 1 to 3 rounds. A criterion stops collecting rounds once it is agreed. |

Paths in `file` and `offendingFile` are relative to the reviewed root. If the GitHub URL pointed at a folder, they are relative to that folder, which is the same path the client sends to `GET /api/projects/:projectId/github/file?path=…`.

### Final finding

| Field | Type | Null? | Meaning |
|-------|------|-------|---------|
| `id` | string | never | Format `agent1-r1-3`: agent, round in which it was raised, counter. For a merged finding, the id of its most severe part. |
| `mergedIds` | string[] | **present only on merged findings** | Ids of all the findings that were merged into this one. |
| `file` | string | yes | |
| `line` | integer ≥ 1 | yes | |
| `severity` | `"high"` \| `"medium"` \| `"low"` | never | A missing or unknown severity from the AI becomes `"medium"`. |
| `description` | string | never | A merged finding holds each distinct description on its own line (`\n`), most severe first. |
| `raisedBy` | string[] | never | Always an array: `["agent1"]`, `["agent2"]` or `["agent1", "agent2"]`. **Older stored results may still have a plain string here.** |
| `otherDecision` | `"accept"` \| `"reject"` \| `"reject_ignored"` \| `null` | yes | How the *other* agent judged this finding in the last round. `null` = not judged: the finding was added in the last round, or the other agent's reply had no response for it. `"reject_ignored"` (second review only) = a rejection without valid code evidence; it does not count as a dispute. Merged findings raised by both agents are always `"accept"`. |
| `firstReviewId`, `keptWithoutEvidence` | string, `true` | **second review only, may be absent** | As in the [round](#round) findings. Not present on merged findings. |

Example of a merged finding, where both agents reported the same file and line:

<!-- example:merged-finding -->
```json
{
  "id": "agent2-r1-3",
  "mergedIds": ["agent1-r1-2", "agent2-r1-3"],
  "file": "client/src/App.jsx",
  "line": 6,
  "severity": "high",
  "description": "This block is hard to follow because of its variable names.\nNames like x and tmp hide what these values are for.",
  "raisedBy": ["agent1", "agent2"],
  "otherDecision": "accept"
}
```

### Round

`{ "round": <1-3>, "agent1": <position>, "agent2": <position> }`

A position is one agent's view of the criterion in that round:

| Field | Type | In round 1? | In rounds 2–3? | Meaning |
|-------|------|-------------|----------------|---------|
| `category` | string | yes | yes | |
| `rating` | integer 1–5 | yes | yes | |
| `reasoning` | string | yes | yes | Can be empty. |
| `findings` | array of `{ id, file, line, severity, description }` | yes | yes | The findings the agent holds *in this round*. They have no `raisedBy`/`otherDecision`. `file` and `line` can be null. In the second review a finding may also have `firstReviewId` (the first-review finding it reports again) and `keptWithoutEvidence: true` (the agent left it out without valid code evidence, so the server put it back). |
| `agree` | boolean | **absent** | yes | What the agent itself says. Shown for information only: it does **not** decide the status. |
| `responses` | array of `{ findingId, decision, reason }` | **absent** | yes | The agent's verdict on the *other* agent's findings from the previous round. `decision` is `"accept"` or `"reject"`; `reason` can be empty. Only ids that existed are kept. **Second review:** a rejection also has `codeEvidence` (`{ file, line, quote, explanation }` or `null`), and one without valid evidence has `decision: "reject_ignored"` and `ignoredBecause` (see [section 5](#5-post-apiprojectsprojectidsecond-review)). |
| `dropped` | array | **second review only** | **second review only** | Own findings the agent stopped reporting in this round: `{ findingId, file, line, severity, description, reason, codeEvidence, accepted }`, plus `ignoredBecause` when `accepted` is false (the finding was then put back). Empty when nothing was dropped. |
| `reviewerInputUse` | string | **second review only** | **second review only** | How the human reviewer's input affected this agent's position, or `"no input"`. Missing from the AI reply becomes `"no input"`. Absent in the first review. |

---

## 5. `POST /api/projects/:projectId/second-review`

**Purpose:** the human reviewer responds to the first review. **The same two agents**, the Strict Reviewer and the Skeptic, then review the code again with that response, and argue again with the same loop as the first review: at most 3 rounds, with the same [agreement rule](#6-behaviour-rules). There is no third AI role. The final summary is **not written by an AI**: the server's Supervisor builds it from the results (see [Supervisor summary](#supervisor-summary)).

**Request body (reviewer input):**

<!-- example:second-review-request -->
```json
{
  "general": "Tests were not part of this assignment.",
  "perCriterion": {
    "Testing": "Tests were not part of this assignment.",
    "security": "The id is validated by the validateObjectId middleware in server/middleware/validate.js."
  }
}
```

| Field | Type | Rules |
|-------|------|-------|
| `general` | string, optional | Trimmed and cut to 5000 characters. A non-string is treated as empty. |
| `perCriterion` | object, optional | Keys are criterion names in any letter case. Unknown names and empty or non-string values are **dropped silently**. Each value is trimmed and cut to 2000 characters. |

At least one non-empty `general` or `perCriterion` note is required.

The current client builds `perCriterion` from the per-row comment boxes and the "Mark as AI false detection" button, which adds the sentence `I mark the AI findings for this criterion as a false detection.` That is client behaviour; the server accepts any text.

**What the server does, in order:**

1. Loads the project (404). Requires a two-agent first review: exactly 13 results, each with a `status` (400 otherwise; old 12-category results do not count).
2. Validates the body (400 if nothing usable).
3. **Saves `reviewerResponse` and sets `secondReview` to `null` before calling the AI**, so the text survives a failure. No socket event is sent at this point.
4. Downloads the code again from GitHub, with the same file selection and size cap as `analyze` (see [section 8](#8-what-code-is-reviewed-truncation)). This is the branch's current code: if the repository changed after the first review, the agents see the new code, and line numbers in the first-review findings may no longer match. A GitHub failure now fails the request.
5. Runs the two-agent review again:
   - **Round 1:** each agent receives the full code (the same `MAX_CODE_CHARS_PER_AGENT` cap), the first review's final result per criterion, and the reviewer's general response and per-criterion notes. The first-review result holds `category`, `status`, `rating`, `scores`, and the findings with `id`, `file`, `line`, `severity`, `description` and `raisedBy`; the rounds are not included.
   - **What the agents are told:**
     - The reviewer is the authority on intent, requirements, scope and design decisions, for example "this is intentional", "out of scope" or "this is a dummy value".
     - The reviewer is **not** an authority on facts about code that is not shown, for example "input is sanitized elsewhere". A technical finding must not be dropped or rejected only because the reviewer says so.
     - To drop or reject a finding, the agent must cite evidence in the reviewed code (`codeEvidence`, see below). For a statement about intent or scope, it cites the line the statement is about.
     - If a reviewer's claim cannot be verified in the reviewed code, the agent keeps the finding and writes in its reasoning: "the reviewer states X; this cannot be verified in the reviewed code". It may lower the severity, but not remove the finding.
   - **First-review findings:** an agent reports again each first-review finding it raised and still stands behind, with a new id and `firstReviewId` set to the old id. It may change the severity. A first-review finding it raised and does not report again must be listed in `dropped` with code evidence.
   - **What the server enforces** (in every round of the second review, not in the first review):
     - **Rejections:** a `"reject"` without valid code evidence becomes `"reject_ignored"`. It does not count as a dispute, so the finding stays and counts as confirmed.
     - **Drops:** an own finding the agent no longer reports is kept unless `dropped` has an entry for it with valid code evidence. That is a first-review finding it raised (round 1), or a finding it held in the previous round (rounds 2–3). A finding that is put back keeps its file, line, severity and description and gets `keptWithoutEvidence: true`.
     - **Matching in round 1:** a first-review finding counts as reported again when a new finding has its id as `firstReviewId`, or has the same file and line (the same duplicate rule as in [section 6](#6-behaviour-rules)).
     - **Valid code evidence:** `codeEvidence` is `{ file, line, quote, explanation }`. The file must be one of the reviewed files, that is one of the whole files included under `MAX_CODE_CHARS_PER_AGENT`. The line must be inside that file. The quote must be at least 3 characters and appear, ignoring case and spacing, on that line or up to 2 lines before or after it.
     - **What this does not check:** the server checks that the cited code exists, not that it proves the agent's point.
   - **Rounds 2–3:** the same as in the first review, with positions plus code snippets. The reviewer's input is repeated in every round; the first-review result is not.
   - In every round, each agent also returns `reviewerInputUse` for each criterion: one short sentence on how the reviewer's input affected its position, or `"no input"`.
6. Builds the result per criterion and the Supervisor summary, saves `secondReview`, sends `projectUpdated`, and returns it.

**Cost:** like the first review, the second review makes **2 to 6 Gemini calls** (2 per round), plus one for each retried malformed reply. The earlier design made 1–2 calls. A full session, the first review plus the second review, is therefore 4 to 12 calls plus retries. Round 1 sends the full code again, together with the first-review result and the reviewer's input, so the second review's prompts are larger than the first review's.

**Response `200`:** the [second-review result](#second-review-result).

Example. The real `criteria` array has 13 items in the order of section 2; two are shown. *Testing* changed because of the reviewer's note and was agreed in round 1. *Security* was `not_agreed` in the first review; after the note, the Strict Reviewer dropped the injection issue, citing the route line that applies the middleware as code evidence, kept a smaller issue at `low`, and both agreed in round 2.

<!-- example:second-review-response -->
```json
{
  "summary": "Overall score: 3.3 / 5 (average of the 13 final ratings, rounded down; a not-agreed criterion counts with the lower of the two scores).\nThe agents agreed on 12 of 13 criteria.\nNot agreed: Ethics and transparency.\nRating changed versus the first review: Testing 2 -> 4; Security 2 -> 3.\nHighest-severity confirmed findings (medium): Error handling (server/routes/users.js:57): Database errors are caught and ignored, so the client gets an empty list instead of an error.\nDisputed high-severity findings: none.",
  "overallRating": 3.3,
  "supervisor": {
    "agreed": 12,
    "notAgreed": ["Ethics and transparency"],
    "changed": [
      { "category": "Testing", "from": 2, "to": 4 },
      { "category": "Security", "from": 2, "to": 3 }
    ],
    "topSeverity": "medium",
    "topFindings": [
      {
        "category": "Error handling",
        "id": "agent1-s1-2",
        "file": "server/routes/users.js",
        "line": 57,
        "severity": "medium",
        "description": "Database errors are caught and ignored, so the client gets an empty list instead of an error.",
        "raisedBy": ["agent1"]
      }
    ],
    "topFindingsTotal": 1,
    "disputedHigh": [],
    "disputedHighTotal": 0
  },
  "criteria": [
    {
      "category": "Testing",
      "rating": 4,
      "previousRating": 2,
      "firstReviewStatus": "agreed",
      "status": "agreed",
      "scores": { "agent1": 4, "agent2": 4 },
      "verdict": "improved",
      "reasoning": "Strict Reviewer: No tests, but the assignment did not require them.\nSkeptic: Nothing else to hold against the code here.",
      "reviewerInputApplied": "Strict Reviewer: The reviewer said tests were not part of the assignment, so missing tests no longer count against the code.\nSkeptic: Tests were out of scope, as the reviewer said.",
      "severity": null,
      "offendingFile": null,
      "offendingLine": null,
      "confirmedFindings": [],
      "findings": [],
      "rounds": [
        {
          "round": 1,
          "agent1": { "category": "Testing", "rating": 4, "reasoning": "No tests, but the assignment did not require them.", "findings": [], "dropped": [], "reviewerInputUse": "The reviewer said tests were not part of the assignment, so missing tests no longer count against the code." },
          "agent2": { "category": "Testing", "rating": 4, "reasoning": "Nothing else to hold against the code here.", "findings": [], "dropped": [], "reviewerInputUse": "Tests were out of scope, as the reviewer said." }
        }
      ]
    },
    {
      "category": "Security",
      "rating": 3,
      "previousRating": 2,
      "firstReviewStatus": "not_agreed",
      "status": "agreed",
      "scores": { "agent1": 3, "agent2": 4 },
      "verdict": "improved",
      "reasoning": "Strict Reviewer: Keeping the low finding: the request body is still not validated.\nSkeptic: The unvalidated body is a fair low-severity point.",
      "reviewerInputApplied": "Strict Reviewer: The route applies the validateObjectId middleware the reviewer named (users.js:40), so I dropped the injection issue; the unchecked body remains, at low.",
      "severity": "low",
      "offendingFile": "server/routes/users.js",
      "offendingLine": 43,
      "confirmedFindings": [
        { "id": "agent1-s1-1", "file": "server/routes/users.js", "line": 43, "severity": "low", "description": "The request body is passed to update() without checking its fields.", "raisedBy": ["agent1"] }
      ],
      "findings": [
        { "id": "agent1-s1-1", "file": "server/routes/users.js", "line": 43, "severity": "low", "description": "The request body is passed to update() without checking its fields.", "raisedBy": ["agent1"], "otherDecision": "accept" }
      ],
      "rounds": [
        {
          "round": 1,
          "agent1": {
            "category": "Security",
            "rating": 3,
            "reasoning": "The route validates the id with middleware before the handler, so injection is not possible; the body is still unchecked.",
            "findings": [
              { "id": "agent1-s1-1", "file": "server/routes/users.js", "line": 43, "severity": "low", "description": "The request body is passed to update() without checking its fields." }
            ],
            "dropped": [
              {
                "findingId": "agent1-r1-1",
                "file": "server/routes/users.js",
                "line": 42,
                "severity": "high",
                "description": "The user id from req.params goes into the query without validation, which allows NoSQL injection.",
                "reason": "The reviewer named the validateObjectId middleware, and the route applies it before the handler.",
                "codeEvidence": { "file": "server/routes/users.js", "line": 40, "quote": "router.put('/:id', validateObjectId, async (req, res) => {", "explanation": "validateObjectId runs before the handler that uses req.params.id." },
                "accepted": true
              }
            ],
            "reviewerInputUse": "The route applies the validateObjectId middleware the reviewer named (users.js:40), so I dropped the injection issue; the unchecked body remains, at low."
          },
          "agent2": { "category": "Security", "rating": 4, "reasoning": "The id is validated; no real security issue left.", "findings": [], "dropped": [], "reviewerInputUse": "This confirms what I argued in the first review." }
        },
        {
          "round": 2,
          "agent1": {
            "category": "Security",
            "rating": 3,
            "reasoning": "Keeping the low finding: the request body is still not validated.",
            "findings": [
              { "id": "agent1-s1-1", "file": "server/routes/users.js", "line": 43, "severity": "low", "description": "The request body is passed to update() without checking its fields." }
            ],
            "agree": true,
            "responses": [],
            "dropped": [],
            "reviewerInputUse": "The route applies the validateObjectId middleware the reviewer named (users.js:40), so I dropped the injection issue; the unchecked body remains, at low."
          },
          "agent2": {
            "category": "Security",
            "rating": 4,
            "reasoning": "The unvalidated body is a fair low-severity point.",
            "findings": [],
            "agree": true,
            "responses": [
              { "findingId": "agent1-s1-1", "decision": "accept", "reason": "The body reaches the update without any checks." }
            ],
            "dropped": [],
            "reviewerInputUse": "no input"
          }
        }
      ]
    }
  ],
  "meta": { "rounds": 3, "geminiCalls": 6, "codeChars": 48210, "promptChars": 152304, "files": 7, "filesIncluded": 7, "filesTotal": 7, "skippedFiles": [], "truncated": false, "mock": false, "agreed": 12, "notAgreed": 1 },
  "startedAt": "2026-12-06T10:15:02.114Z",
  "finishedAt": "2026-12-06T10:17:31.876Z"
}
```

### Second-review result

| Field | Type | Null? | Meaning |
|-------|------|-------|---------|
| `summary` | string | never | Built by the Supervisor, not by an AI. Six lines separated by `\n`: overall score, how many criteria agreed, the not-agreed criteria, rating changes against the first review, the highest-severity confirmed findings, and the disputed high-severity findings. See below. |
| `overallRating` | number | never | Average of the 13 final ratings, **rounded down to one decimal** (for example 3.46 → 3.4). |
| `supervisor` | object | never | The structured data behind `summary`, see below. |
| `criteria` | array of 13 | never | One item per criterion, in the order of section 2. |
| `meta` | object | never | Same as `argumentLog` from the first review, without times: `{ rounds, geminiCalls, codeChars, promptChars, files, filesIncluded, filesTotal, skippedFiles, truncated, mock, agreed, notAgreed }`. `geminiCalls` is 0 with `MOCK_AI=1`. The file fields are described in [section 8](#8-what-code-is-reviewed-truncation). |
| `startedAt`, `finishedAt` | ISO date strings | never | |

Each item of `criteria`. The fields the current client uses come first.

| Field | Type | Null? | Meaning |
|-------|------|-------|---------|
| `category` | string | never | |
| `rating` | integer 1–5 | never | Final score of the second review, as in the first review: the average of the two agents' last scores rounded down when `agreed`, the **lower** score when `not_agreed`. |
| `previousRating` | integer 1–5 | never in practice | `rating` from the first review. |
| `firstReviewStatus` | `"agreed"` \| `"not_agreed"` | never in practice | `status` from the first review. |
| `verdict` | `"improved"` \| `"lowered"` \| `"unchanged"` \| `"not_agreed"` | never | `"not_agreed"` when the agents still disagree after the second review; otherwise derived from `rating` against `previousRating`. |
| `reviewerInputApplied` | string | never (empty `""` when no agent used the input) | Built from the agents' last `reviewerInputUse`: one line per agent, `"<Agent name>: <text>"`, leaving out agents that said `"no input"`. |
| `confirmedFindings` | array of `{ id, file, line, severity, description, raisedBy }` | never (can be empty) | The second review's findings that the other agent did not reject. |
| `status` | `"agreed"` \| `"not_agreed"` | never | Agreement in the second review. |
| `scores` | `{ "agent1": int, "agent2": int }` | never | Each agent's last score in the second review. |
| `reasoning` | string | never | `"Strict Reviewer: <text>\nSkeptic: <text>"` from the last round. |
| `severity`, `offendingFile`, `offendingLine` | as in [section 4](#4-criterion-result) | yes | Computed the same way, from the second review's findings. |
| `findings` | array of [final findings](#final-finding) | never (can be empty) | As in section 4: duplicates merged; when `not_agreed`, rejected findings are included. |
| `rounds` | array of [rounds](#round), 1–3 | never | The second review's argument. Every position also has `reviewerInputUse` (string; `"no input"` when the input did not affect it). |

Finding ids in the second review use `s` instead of `r`, for example `agent1-s1-2` (agent, second review, round 1, counter), so they never clash with first-review ids.

### Supervisor summary

The Supervisor is plain server code (`supervise()` in `server/services/secondReview.js`), so the same results always give the same summary.

| `supervisor` field | Meaning |
|--------------------|---------|
| `agreed` | Number of criteria with `status: "agreed"`. |
| `notAgreed` | Names of the criteria still `"not_agreed"`, in the order of section 2. |
| `changed` | `[{ category, from, to }]` for every criterion whose `rating` differs from `previousRating`. |
| `topSeverity` | The highest severity among the confirmed findings (`"high"`, `"medium"` or `"low"`), or `null` when there are none. |
| `topFindings` | Up to 5 confirmed findings with that severity: `{ category, id, file, line, severity, description, raisedBy }`. |
| `topFindingsTotal` | How many confirmed findings have that severity; it can be more than 5. |
| `disputedHigh` | Up to 5 **disputed** findings with severity `"high"`, same shape as `topFindings`. |
| `disputedHighTotal` | How many disputed high-severity findings there are; it can be more than 5. |

The findings come from each criterion's `findings`. A finding is **disputed** when the other agent rejected it with valid code evidence (`otherDecision: "reject"`), which only happens in a not-agreed criterion; every other finding is **confirmed**. A disputed finding never appears in `topFindings`.

The summary lines are, in order:

1. `Overall score: <overallRating> / 5 (average of the 13 final ratings, rounded down; a not-agreed criterion counts with the lower of the two scores).`
2. `The agents agreed on <agreed> of 13 criteria.`
3. `Not agreed: <names>.`, or `Not agreed: none.`
4. `Rating changed versus the first review: <Name> <from> -> <to>; ...`, or `No rating changed versus the first review.`
5. `Highest-severity confirmed findings (<severity>): <Name> (<file>:<line>): <first line of the description>; ...`, with `; and N more` added when there are more than 5. When there are none, the line is `No confirmed findings remain.`
6. `Disputed high-severity findings (the agents did not agree): <Name> (<file>:<line>): <first line of the description> [disputed]; ...`, with `; and N more` added when there are more than 5. When there are none, the line is `Disputed high-severity findings: none.`

**Errors:**

| Status | Body `error` | When |
|--------|--------------|------|
| 400 | `Run the two-agent review first.` | No complete two-agent first review exists. |
| 400 | `Write a response: a general comment or at least one note on a criterion.` | No usable input, including a missing body. |
| 400 | `Invalid GitHub URL` | As in section 3. `reviewerResponse` is already saved. |
| 400 | `No reviewable code files found in this repository.` | As in section 3. `reviewerResponse` is already saved. |
| 400 | `No code file fits the review size limit of <N> characters (MAX_CODE_CHARS_PER_AGENT), so nothing could be reviewed.` | As in section 3. `reviewerResponse` is already saved. |
| 404 | `Project not found` | |
| 404, 403, 429 or another GitHub status | `Failed to fetch repo info` / `Failed to fetch repo tree` | GitHub refused the request, as in section 3. `reviewerResponse` is already saved. |
| 409 | `A review is already running for this project (started <ISO time>). Wait for it to finish, then try again.` | As in section 3. Also when the running one is a `second-review`, in which case the message starts with `A second review is already running`. Nothing is saved. |
| 429 | `Too many AI requests from this network. Please wait a few minutes and try again.` | Shared rate limit, as in section 3. |
| 429 | `This project has reached its limit of <N> reviews in 24 hours (MAX_REVIEWS_PER_PROJECT_PER_DAY). The next review is possible after <ISO time>.` | Daily limit, as in section 3. Nothing is saved. |
| 502 | `The AI returned an unexpected response. Please try again.` | An agent's reply was invalid twice. `reviewerResponse` stays saved, and `secondReview` is `null`. |
| 503 | `The AI model is currently experiencing high demand. Please try again in a few moments.` | As in section 3. |
| any 4xx/5xx from Gemini | Gemini's own message | As in section 3. |
| 500 | `Failed to run the second review` | Anything else, including an invalid id and all Gemini keys being rate-limited. |

---

## 6. Behaviour rules

- **Rounds:** round 1 is an independent review by each agent of the full code. Rounds 2 and 3 are the argument: each agent sees both positions plus only the code around the cited findings, accepts or rejects each of the other agent's findings with a reason, keeps or drops its own, and may add missed issues. **At most 3 rounds.** Each agent makes one Gemini call per round, covering all 13 criteria at once, and the agents run one after the other. A review therefore makes 2, 4 or 6 calls, plus one for each retried malformed reply.
- **Agreement** is checked for each criterion after every round, from the positions only. The `agree` flags are ignored:
  - **Round 1:** agreed if the two scores differ by at most 1 **and neither agent has any finding**.
  - **Rounds 2–3:** agreed if the two scores differ by at most 1 **and no finding is still disputed**. A finding is disputed when its author still keeps it and the other agent's latest response rejects it.
  - Once agreed, a criterion is frozen: no more rounds are recorded for it. The loop stops early when all 13 are agreed. A criterion still open after round 3 is `"not_agreed"`, and both positions and scores are kept.
- **Final rating:**
  - agreed: `floor((agent1 score + agent2 score) / 2)`, so 4 and 5 gives 4;
  - not agreed: the **lower** of the two scores (conservative), so 2 and 5 gives 2.
  - Both scores are always kept in `scores`. This applies to the first and the second review.
- **Duplicate merging** in the final `findings`: two findings are the same issue when they have the same file and line, with a leading `./` or `/` ignored. Without a file and line, they are the same issue when their descriptions are equal after lowercasing and removing punctuation. If one has a file but no line, the file must also match. A merged finding:
  - takes the highest severity and that finding's id, file and line;
  - lists all original ids in `mergedIds`;
  - joins the distinct descriptions;
  - lists both agents in `raisedBy`, and counts as accepted.

  Merging happens only in the final result, never inside `rounds`.
- **Both reviews use these rules:** the second review runs the same loop with the same two agents. Only its first round differs (see [section 5](#5-post-apiprojectsprojectidsecond-review)).
- **Agents only review:** both agents are told never to write or suggest replacement code.
- **Malformed AI output:** each Gemini call is validated. It must have all 13 criteria (names matched in any letter case), each with a rating. The rating is rounded and clamped to 1–5. Findings without a description are dropped. Invalid output is retried once, and then the request fails with 502.

---

## 7. Socket event `projectUpdated`

- Connect with socket.io to the server's base URL. socket.io is configured with the same allowed origins as the HTTP API.
- Join the room of a project by emitting `joinProject` with the project id; leave it with `leaveProject`.
- **`projectUpdated`** is sent to room `project_<id>`, and to the room `lecturers`. The payload is the whole project document: the same fields as `GET /api/projects/:projectId`, including `_id`, `createdAt` and `updatedAt`.
- **When it is sent:**
  - after a successful `analyze`;
  - after a successful `second-review`;
  - after `PATCH /api/projects/:projectId` (ticked criteria and per-criterion notes);
  - after the hidden `check-requirements` endpoint.
- **When it is not sent:** when a request fails, or when `second-review` saves the reviewer's response before calling the AI.
- After a new `analyze`, the payload has `reviewerResponse: null` and `secondReview: null`. The client should clear any shown final review.

---

## 8. What code is reviewed (truncation)

1. **File filter:**
   - Only files ending in `.js .jsx .ts .tsx .py .java .cpp .c .go .rb .php .html .css .json` are used. Other file types (Markdown, YAML, C#, Kotlin, …) are not reviewed at all.
   - Every file inside a folder named `node_modules`, `.git`, `dist` or `build`, at any depth, is skipped. Only whole folder names count, so `src/rebuild.js` is reviewed.
   - These are also skipped, ignoring letter case: lock files (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`), minified files (`*.min.js`), source maps (`*.map`), and every `.json` file except `package.json`, in any folder.
   - Files dropped by this filter are not code to review, so they are **not** listed in `skippedFiles`.
   - If the URL points at a folder, only files inside it are used.
   - **Uploaded folders** have three more limits, applied in priority order at upload: 200 KB per file and 5 MB in total (reason `"file_too_large"`), and 300 files (reason `"file_limit"`).
2. **Priority order** (`byPriority` in `server/services/codeFiles.js`):
   1. Source files (`.js .jsx .ts .tsx .py .java .go .rb .php .c .cpp`), then `.html` and `.css`, then `package.json`.
   2. Within each group, non-test files before test files. A test file has a `test`, `tests`, `__tests__` or `spec` folder in its path, or ends in `.test.<ext>` or `.spec.<ext>`.
   3. Then shallower paths first, then alphabetical.
3. **At most 100 files**, the first 100 in priority order. The others are listed in `skippedFiles` with reason `"file_limit"`.
4. Files that fail to download are listed with reason `"download_failed"`.
5. **Size limit, whole files only:**
   - Each file is numbered line by line. In priority order, a file is included only if it fits completely in what is left of **`MAX_CODE_CHARS_PER_AGENT` characters (default 400,000)**. The size counts the file header and the line numbers.
   - **A file is never cut.** A file that does not fit is skipped, with reason `"size_limit"` and its size in `chars`, and the next files are still tried, so smaller files after a large one can still be included.
   - If not even one file fits, the request fails with 400 and no Gemini call is made.
   - Splitting large code into parts is not implemented.
6. **Reporting:** both reviews return the same four fields in their meta (`argumentLog` for `analyze`, `meta` for `second-review`):

   | Field | Meaning |
   |-------|---------|
   | `filesIncluded` | Files the agents received (also in `files`). |
   | `filesTotal` | `filesIncluded` + the number of `skippedFiles`. |
   | `skippedFiles` | `[{ path, reason }]` for every code file **not** reviewed. `reason` is `"size_limit"` (with `chars`), `"file_limit"`, `"download_failed"` or, for an uploaded folder, `"file_too_large"`. Order: size-limit files first, then download failures, then file-limit files, then the files skipped at upload. |
   | `truncated` | `true` when `skippedFiles` is not empty. |

   The client shows a warning listing the skipped files on the Review tab and the Final Review tab. The server log line says `<filesIncluded>/<filesTotal> files (<n> NOT reviewed)`.
7. **Agents only see the included files.** Findings, snippets and code evidence can only refer to them.
8. **Argument rounds**, in both reviews, receive only code snippets: 5 lines before and after each cited line, or the first 20 lines of the file when a finding has no line. Overlapping snippets are joined, and the total is at most 40,000 characters.
9. **The second review loads the code again** (from GitHub, or the stored upload) with the same selection and size limit. If the repository did not change, the same files are included and skipped.

---

## 9. Project fields

Stored on the `Project` document and returned by `GET /api/projects/:projectId` and in `projectUpdated`:

| Field | Default | Set by | Content |
|-------|---------|--------|---------|
| `analysisResults` | `[]` | `analyze` | The 13 [criterion results](#4-criterion-result). Projects reviewed before the two-agent version may hold 12 old-style items without `status`. |
| `argumentLog` | `null` | `analyze` | Summary of the run, see below. |
| `reviewerResponse` | `null` | `second-review`; reset by `analyze` | `{ general, perCriterion, submittedAt }`, where `general` is `""` when only notes were sent. |
| `secondReview` | `null` | `second-review`; reset by `analyze` and at the start of `second-review` | The [second-review result](#second-review-result). |
| `studentOverrides` | `{}` | `PATCH` | `{ [criterion]: { isNonIssue?: boolean, comment?: string } }`: the client's per-row notes and "false detection" marks. The name is kept for compatibility. |
| `checkedChecklistIds` | `[]` | `PATCH` | Ids (1–13) of the criteria the reviewer ticked off. |
| `source` | `"github"` | upload | `"github"` or `"folder"`. Older projects have no value and count as `github`. |
| `folderName` | | upload | Name of the uploaded folder; only when `source` is `"folder"`. The code itself is in the separate `UploadedFolder` collection and is never part of the project document. |
| `githubUrl`, `uploadedAt`, `createdAt`, `updatedAt` | | upload / Mongoose | |

Example `argumentLog`:

<!-- example:argument-log -->
```json
{
  "rounds": 3,
  "geminiCalls": 6,
  "codeChars": 196412,
  "promptChars": 498730,
  "files": 41,
  "filesIncluded": 41,
  "filesTotal": 44,
  "skippedFiles": [
    { "path": "server/data/seed.js", "reason": "size_limit", "chars": 61840 },
    { "path": "client/src/legacy/Editor.jsx", "reason": "size_limit", "chars": 9215 },
    { "path": "server/utils/report.js", "reason": "download_failed" }
  ],
  "truncated": true,
  "mock": false,
  "agreed": 11,
  "notAgreed": 2,
  "startedAt": "2026-12-06T10:12:40.021Z",
  "finishedAt": "2026-12-06T10:14:55.734Z"
}
```

`rounds` is the number of rounds the whole review ran. `geminiCalls` counts the agent calls including JSON retries (0 with `MOCK_AI`). `promptChars` is the approximate number of prompt characters sent: each prompt's length times the calls that sent it. With `MOCK_AI` it is the length of the prompts that would have been sent. `codeChars` is the number of code characters each agent received in round 1: the included whole files, never more than `MAX_CODE_CHARS_PER_AGENT`. `files`, `filesIncluded`, `filesTotal`, `skippedFiles` and `truncated` are described in [section 8](#8-what-code-is-reviewed-truncation). Projects reviewed before this version have no `filesIncluded`, `filesTotal`, `skippedFiles` or `truncated`; the client then shows no notice.

Example `reviewerResponse`:

<!-- example:reviewer-response -->
```json
{
  "general": "Tests were out of scope for this assignment.",
  "perCriterion": { "Testing": "Not required by the assignment." },
  "submittedAt": "2026-12-06T10:15:02.101Z"
}
```

---

## 10. Configuration switches

| Variable | Default | Effect |
|----------|---------|--------|
| `MOCK_AI` | off | `MOCK_AI=1` (exactly `1`) replaces every Gemini call with built-in fake answers, so `geminiCalls` is 0 and no API key or quota is used. GitHub and MongoDB are still used, so a real `githubUrl` is still needed. The response shapes are identical to real ones. File selection and the size limit run before the agents, so `filesIncluded`, `filesTotal`, `skippedFiles` and `truncated` are the same as in a real run, and fake findings only cite files that were included. Fake texts start with `[mock agent1]` or `[mock agent2]`. Both fake reviews are deterministic.<br>**First review:** shows every case. *Bugs and errors* and *Performance* agree in round 1 (Performance with scores 4 and 5, giving 4); *Error handling* agrees after a concession; *Implementation* agrees in round 3; *Security* and *Ethics and transparency* end `not_agreed`; *Readability* shows merged findings.<br>**Second review:** each agent starts from its own first-review score and findings. For a criterion with a per-criterion note, each agent lowers its findings by one severity level and raises its score by 1, so the fake *Security* goes from `not_agreed` to agreed when it gets a note. Low findings are dropped with code evidence (the line the finding points to), so the drop is accepted. A low finding without a file has no evidence, so the server keeps it (`keptWithoutEvidence`), as with the fake *Readability* linter finding. A criterion that was `not_agreed` and got no note stays `not_agreed` for all 3 rounds: the Skeptic rejects the Strict Reviewer's findings with code evidence, and the final rating is the lower score. The general response alone changes nothing in the fake answers. |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | The Gemini model used by both agents, in the first and the second review. An empty value uses the default. It does **not** affect the hidden chat and requirements-check features, which still use `gemini-2.5-flash`. |
| `GEMINI_FALLBACK_MODEL` | none | A second Gemini model for both agents, tried once per key only after the main model stayed overloaded (5xx) through all retries. A server log line says when it is used. If it fails too, the request fails with the 503 of section 3. |
| `MAX_CODE_CHARS_PER_AGENT` | `400000` | The size limit of section 8. Only whole files that fit are reviewed; the others are listed in `skippedFiles`. |
| `MAX_REVIEWS_PER_PROJECT_PER_DAY` | `10` | Reviews (first and second together) per project in any 24 hours; `0` = no limit; empty or invalid = 10. See [Cost guard](#cost-guard). Read on every request, so it applies to the next review, but the counts are kept in memory and reset on restart. |

`GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` and `MAX_CODE_CHARS_PER_AGENT` are read once, when the server starts; `MOCK_AI` is checked on every AI call. Restart the server after changing any of them.
