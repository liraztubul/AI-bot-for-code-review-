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

- [x] Load code from GitHub and review it with Gemini (from the base system)
- [ ] Two agents that argue about each criterion, with a limit of 3 rounds
- [ ] Reviewer response and input, and a second review
- [ ] Score per criterion and for the whole code, before and after the author's changes
- [ ] Review of the changed code only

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
