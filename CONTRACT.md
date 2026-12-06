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
3. Picks up to 100 code files and downloads them (see [Truncation](#8-what-code-is-reviewed-truncation)).
4. Runs the review: 2 to 6 Gemini calls in sequence, plus one retry for each malformed AI reply.
5. Saves `analysisResults` and `argumentLog`, and **resets `reviewerResponse` and `secondReview` to `null`**.
6. Sends the socket event `projectUpdated` (see [section 7](#7-socket-event-projectupdated)).

**Response `200`:** a JSON array of **exactly 13** [criterion results](#4-criterion-result), in the order of section 2.

Example. The real array has 13 items; two are shown here. *Performance* was agreed in round 1. *Security* stayed in dispute for all 3 rounds.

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
| 404 | `Project not found` | No project with this id. |
| 404, 403, 429 or another GitHub status | `Failed to fetch repo info` / `Failed to fetch repo tree` | GitHub refused the request (repository missing or private, GitHub rate limit, …). The HTTP status is GitHub's status. |
| 429 | `Too many AI requests from this network. Please wait a few minutes and try again.` | Rate limit (see below). Also sends a `Retry-After` header in seconds. |
| 502 | `The AI returned an unexpected response. Please try again.` | An agent returned invalid JSON, or JSON without all 13 criteria or without a rating, twice in a row. |
| 503 | `The AI model is currently experiencing high demand. Please try again in a few moments.` | The error message contains "503". In practice, Gemini was unavailable and no other API key was free. |
| any 4xx/5xx from Gemini | Gemini's own message | Gemini rejected the request with a status the key failover does not retry, for example 400, or 404 for a model name that does not exist. |
| 500 | `Failed to analyze project` | Anything else. This includes an id that is not a valid MongoDB id, and **all Gemini keys being rate-limited (429)**: that ends here as a 500, not as a 429. |

**Rate limit:** 40 requests per 15 minutes per client IP. The counter is **shared** between `analyze`, `second-review` and the hidden `check-requirements` endpoint. Every request counts, including ones that fail. The counter lives in server memory and resets when the server restarts. The server does not set Express `trust proxy`, so behind a reverse proxy all clients may share one counter.

**Gemini key failover:** if a Gemini key returns 429, 403 or 5xx, the server switches to the next key in `GEMINI_API_KEYS` and does not use the failed key again for **one hour**. With a single key, one such error blocks the AI for an hour, and requests fail with 503 or 500 as described above. These extra attempts with other keys are not counted in `geminiCalls`.

---

## 4. Criterion result

Each item of the `/analyze` array and of `Project.analysisResults`:

| Field | Type | Null? | Meaning |
|-------|------|-------|---------|
| `category` | string | never | One of the 13 names. |
| `rating` | integer 1–5 | never | Final score: the average of the two agents' last scores, **rounded down**. |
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
| `otherDecision` | `"accept"` \| `"reject"` \| `null` | yes | How the *other* agent judged this finding in the last round. `null` = not judged: the finding was added in the last round, or the other agent's reply had no response for it. Merged findings raised by both agents are always `"accept"`. |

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
| `findings` | array of `{ id, file, line, severity, description }` | yes | yes | The findings the agent holds *in this round*. They have no `raisedBy`/`otherDecision`. `file` and `line` can be null. |
| `agree` | boolean | **absent** | yes | What the agent itself says. Shown for information only: it does **not** decide the status. |
| `responses` | array of `{ findingId, decision, reason }` | **absent** | yes | The agent's verdict on the *other* agent's findings from the previous round. `decision` is `"accept"` or `"reject"`; `reason` can be empty. Only ids that existed are kept. |

---

## 5. `POST /api/projects/:projectId/second-review`

**Purpose:** the human reviewer responds to the first review, and a third AI role, the "Lead Reviewer", writes the final review with that response taken into account. It also settles the criteria the agents did not agree on.

**Request body (reviewer input):**

<!-- example:second-review-request -->
```json
{
  "general": "Tests were out of scope for this assignment. The hard-coded URL is a deliberate demo setting.",
  "perCriterion": {
    "Testing": "Not required by the assignment.",
    "security": "I mark the AI findings for this criterion as a false detection. The id is validated by middleware not shown here."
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
3. **Saves `reviewerResponse` and sets `secondReview` to `null` before calling the AI**, so the text survives an AI failure. No socket event is sent at this point.
4. Downloads from GitHub only the files the first-review findings cite, and cuts out the lines around them. If GitHub fails, it continues without code.
5. Makes one Gemini call (two if the first reply is malformed).
6. Saves `secondReview`, sends `projectUpdated`, and returns it.

**Response `200`:** the [second-review result](#second-review-result).

<!-- example:second-review-response -->
```json
{
  "summary": "The code works for the main flow but needs better input validation and error handling. The reviewer explained that tests were out of scope, so Testing was not held against the author. Fix the unvalidated id in the users route first, then the swallowed database errors.",
  "overallRating": 3.2,
  "criteria": [
    {
      "category": "Testing",
      "rating": 4,
      "previousRating": 2,
      "firstReviewStatus": "agreed",
      "verdict": "No automated tests, which the assignment did not require.",
      "reviewerInputApplied": "The reviewer said tests were out of scope, so the score was raised from 2 to 4.",
      "confirmedFindings": []
    },
    {
      "category": "Security",
      "rating": 2,
      "previousRating": 2,
      "firstReviewStatus": "not_agreed",
      "verdict": "The id reaches the query without validation; a malformed id crashes the request.",
      "reviewerInputApplied": "The reviewer mentioned middleware validation, but no such middleware is applied to this route in the code, so the finding stays.",
      "confirmedFindings": [
        {
          "id": "agent1-r1-1",
          "file": "server/routes/users.js",
          "line": 42,
          "severity": "high",
          "description": "The user id from req.params goes into the query without validation, which allows NoSQL injection.",
          "raisedBy": ["agent1"]
        }
      ]
    }
  ],
  "meta": { "geminiCalls": 1, "promptChars": 14873, "mock": false },
  "startedAt": "2026-12-06T10:15:02.114Z",
  "finishedAt": "2026-12-06T10:15:09.876Z"
}
```

The real `criteria` array has 13 items in the order of section 2.

### Second-review result

| Field | Type | Null? | Meaning |
|-------|------|-------|---------|
| `summary` | string | never (never empty) | Addressed to the code's author. The AI is asked for 4–8 sentences; the length is not enforced. |
| `overallRating` | number | never | Average of the 13 final ratings, rounded to **one decimal, to the nearest value** (not rounded down). |
| `criteria[].category` | string | never | |
| `criteria[].rating` | integer 1–5 | never | Final score from the Lead Reviewer. |
| `criteria[].previousRating` | integer 1–5 | never in practice | `rating` from the first review. |
| `criteria[].firstReviewStatus` | `"agreed"` \| `"not_agreed"` | never in practice | `status` from the first review. |
| `criteria[].verdict` | string | never (can be empty) | |
| `criteria[].reviewerInputApplied` | string | never (empty `""` when the input did not concern this criterion) | How the reviewer's input changed, or did not change, the criterion. |
| `criteria[].confirmedFindings` | array of `{ id, file, line, severity, description, raisedBy }` | never (can be empty) | First-review findings that the Lead Reviewer confirmed as real. They are copied from the first review by id, so the AI cannot invent findings. No `mergedIds` or `otherDecision` here. |
| `meta` | `{ geminiCalls, promptChars, mock }` | never | `geminiCalls` is 0 with `MOCK_AI=1`. |
| `startedAt`, `finishedAt` | ISO date strings | never | |

**Errors:**

| Status | Body `error` | When |
|--------|--------------|------|
| 400 | `Run the two-agent review first.` | No complete two-agent first review exists. |
| 400 | `Write a response: a general comment or at least one note on a criterion.` | No usable input, including a missing body. |
| 404 | `Project not found` | |
| 429 | `Too many AI requests from this network. Please wait a few minutes and try again.` | Shared rate limit, as in section 3. |
| 502 | `The AI returned an unexpected response. Please try again.` | Invalid AI reply twice. `reviewerResponse` stays saved, and `secondReview` is `null`. |
| 503 | `The AI model is currently experiencing high demand. Please try again in a few moments.` | As in section 3. |
| any 4xx/5xx from Gemini | Gemini's own message | As in section 3. |
| 500 | `Failed to run the second review` | Anything else, including an invalid id and all Gemini keys being rate-limited. |

GitHub errors do **not** fail this endpoint: the review runs without code snippets.

---

## 6. Behaviour rules

- **Rounds:** round 1 is an independent review by each agent of the full code. Rounds 2 and 3 are the argument: each agent sees both positions plus only the code around the cited findings, accepts or rejects each of the other agent's findings with a reason, keeps or drops its own, and may add missed issues. **At most 3 rounds.** Each agent makes one Gemini call per round, covering all 13 criteria at once, and the agents run one after the other. A review therefore makes 2, 4 or 6 calls, plus one for each retried malformed reply.
- **Agreement** is checked for each criterion after every round, from the positions only. The `agree` flags are ignored:
  - **Round 1:** agreed if the two scores differ by at most 1 **and neither agent has any finding**.
  - **Rounds 2–3:** agreed if the two scores differ by at most 1 **and no finding is still disputed**. A finding is disputed when its author still keeps it and the other agent's latest response rejects it.
  - Once agreed, a criterion is frozen: no more rounds are recorded for it. The loop stops early when all 13 are agreed. A criterion still open after round 3 is `"not_agreed"`, and both positions and scores are kept.
- **Final rating** = `floor((agent1 score + agent2 score) / 2)`. For example 4 and 5 gives 4, and 2 and 5 gives 3. This applies to agreed and not-agreed criteria alike.
- **Duplicate merging** in the final `findings`: two findings are the same issue when they have the same file and line, with a leading `./` or `/` ignored. Without a file and line, they are the same issue when their descriptions are equal after lowercasing and removing punctuation. If one has a file but no line, the file must also match. A merged finding:
  - takes the highest severity and that finding's id, file and line;
  - lists all original ids in `mergedIds`;
  - joins the distinct descriptions;
  - lists both agents in `raisedBy`, and counts as accepted.

  Merging happens only in the final result, never inside `rounds`.
- **Agents only review:** both agents and the Lead Reviewer are told never to write or suggest replacement code.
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

1. **File filter:** only files ending in `.js .jsx .ts .tsx .py .java .cpp .c .go .rb .php .html .css .json`. Any file whose path *contains* `node_modules`, `dist` or `build` anywhere is skipped. This is a text match, so a file such as `src/rebuild.js` is skipped too. Other file types (Markdown, YAML, C#, Kotlin, …) are not reviewed at all.
2. **At most 100 files**, the first 100 in GitHub's tree order. If the URL points at a folder, only files inside it are used.
3. Files that fail to download are skipped silently.
4. All files are joined into one text with numbered lines. Each agent receives at most **`MAX_CODE_CHARS_PER_AGENT` characters (default 200,000)** of it in round 1, and **the rest is cut off**, possibly in the middle of a file. Nothing tells the client that this happened; the log line and `argumentLog.codeChars` show how much was sent. Splitting large code into parts is not implemented.
5. **Argument rounds and the second review** receive only code snippets: 5 lines before and after each cited line, or the first 20 lines of the file when a finding has no line. Overlapping snippets are joined, and the total is at most 40,000 characters.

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
| `githubUrl`, `uploadedAt`, `createdAt`, `updatedAt` | | upload / Mongoose | |

Example `argumentLog`:

<!-- example:argument-log -->
```json
{
  "rounds": 3,
  "geminiCalls": 6,
  "codeChars": 48210,
  "promptChars": 131080,
  "files": 7,
  "mock": false,
  "agreed": 11,
  "notAgreed": 2,
  "startedAt": "2026-12-06T10:12:40.021Z",
  "finishedAt": "2026-12-06T10:14:55.734Z"
}
```

`rounds` is the number of rounds the whole review ran. `codeChars` is the number of code characters each agent received in round 1, after truncation.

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
| `MOCK_AI` | off | `MOCK_AI=1` (exactly `1`) replaces every Gemini call with built-in fake answers, so `geminiCalls` is 0 and no API key or quota is used. GitHub and MongoDB are still used, so a real `githubUrl` is still needed. The response shapes are identical to real ones. Fake texts start with `[mock agent1]`, `[mock agent2]` or `[mock lead]`. The fake review is deterministic and shows every case: *Bugs and errors* and *Performance* agree in round 1 (Performance with scores 4 and 5, giving 4); *Error handling* agrees after a concession; *Implementation* agrees in round 3; *Security* and *Ethics and transparency* end `not_agreed`; *Readability* shows merged findings. In the fake second review, a criterion that received a note gains 1 point. |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | The Gemini model used by both agents and by the Lead Reviewer. An empty value uses the default. It does **not** affect the hidden chat and requirements-check features, which still use `gemini-2.5-flash`. |
| `MAX_CODE_CHARS_PER_AGENT` | `200000` | The truncation limit of section 8. |

`GEMINI_MODEL` and `MAX_CODE_CHARS_PER_AGENT` are read once, when the server starts; `MOCK_AI` is checked on every AI call. Restart the server after changing any of them.
