# AI Code Review Bot

An AI code review bot in which **two AI agents review code against a ten-topic checklist and argue about their findings**. A human reviewer responds to the result, and the bot reviews again, scores the code, and states whether the code is acceptable after the author's changes.

Final project, Braude College of Engineering
**Advisor:** Natali Levi
**Team:** Shon Verbitsky, Liraz Tubul

---

## How it works

1. **Upload:** the reviewer provides the code (a local folder or a repository link).
2. **Review:** two AI agents review each of the ten topics and write their findings, each with a file, a line and a severity level.
3. **Argument:** the agents argue about each topic, until they agree or a round limit is reached.
4. **Response:** the reviewer reads the results and adds a response and input.
5. **Second review:** the bot reviews again, taking the reviewer's response and input into account.
6. **Re-check:** after the author changes the code, the bot reviews the changed code and gives a score before and after.

## The ten review topics

| # | Topic | What is checked |
|---|-------|-----------------|
| 1 | Implementation | Does the change meet its goal, and can it be simpler? |
| 2 | Logic errors and bugs | Inputs or events that could break the code |
| 3 | Error handling and logging | Errors are handled, messages are clear, events are logged |
| 4 | Usability and accessibility | The API or UI is intuitive, accessible and documented |
| 5 | Ethics and morality | Privacy, bias and possible harm to users |
| 6 | Testing and testability | The code is testable and the tests cover the change |
| 7 | Dependencies | Documentation, configuration and effects on other parts |
| 8 | Security and data privacy | Vulnerabilities, authentication, input validation, secrets |
| 9 | Performance | Does the change hurt, or could it improve, performance? |
| 10 | Readability | The code is easy to understand |

The topics follow the code review checklist of Michaela Greiler.

## Project status

Work in progress. This repository started from a basic code review system and is being extended.

- [x] Load code from GitHub and review it with Gemini (from the base system)
- [ ] Two agents that argue about each topic, with a round limit
- [ ] Reviewer response and input, and a second review
- [ ] Score per topic, before and after the author's changes
- [ ] Review of the changed code only

## Tech stack

| Part | Technology |
|------|------------|
| Server | Node.js, Express |
| Client | React, Vite |
| Database | MongoDB |
| AI | Google Gemini API |
| Authentication | Clerk |

This is the stack of the base system, and it may change as the project develops.

## Getting started

**Requirements:** Node.js, a MongoDB database, a Gemini API key, a GitHub token and Clerk keys.

**Server**

```bash
cd server
npm install
copy .env.example .env
node index.js
```

Fill in `.env` with your own keys before starting the server.

**Client**

```bash
cd client
npm install
npm run dev
```

> Never commit the `.env` file. It is listed in `.gitignore`.
