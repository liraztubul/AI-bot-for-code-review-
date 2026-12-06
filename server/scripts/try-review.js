/**
 * Runs the two-agent review (and optionally the second review) from the command
 * line, without MongoDB or the web client. Uses the same file selection and
 * review services as the /analyze and /second-review routes.
 *
 * Usage (PowerShell, from server/):
 *   $env:MOCK_AI="1"; node scripts/try-review.js https://github.com/user/repo
 *   node scripts/try-review.js <githubUrl> --response "Tests were out of scope" --note "Testing=Not required" --out result.json
 *
 * Options:
 *   --response <text>          general reviewer response; runs the second review
 *   --note "<Criterion>=<text>" per-criterion note (repeatable); runs the second review
 *   --max-files <n>            files to review (default 100, same as the route)
 *   --out <file>               write the full JSON result to a file
 *
 * Without MOCK_AI=1 this makes real Gemini calls (4-6 for the review, 1-2 for the second review).
 */
const fs = require('fs');
const { getRepoContext, fetchRepoTree } = require('../services/github');
const { selectCodeFiles, fetchCodeFiles } = require('../services/codeFiles');
const { runReview, buildSnippets } = require('../services/review');
const { normalizeReviewerInput, runSecondReview } = require('../services/secondReview');
const { CRITERIA_NAMES } = require('../services/rubric');
const { isMockAi } = require('../services/agents');

function parseArgs(argv) {
  const args = { url: null, response: '', notes: {}, maxFiles: 100, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--response') args.response = argv[++i] || '';
    else if (a === '--note') {
      const [name, ...rest] = String(argv[++i] || '').split('=');
      args.notes[name.trim()] = rest.join('=').trim();
    } else if (a === '--max-files') args.maxFiles = parseInt(argv[++i], 10) || 100;
    else if (a === '--out') args.out = argv[++i];
    else if (!args.url) args.url = a;
  }
  return args;
}

const pad = (s, n) => String(s ?? '').padEnd(n).slice(0, n);

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.url) {
    console.error('Usage: node scripts/try-review.js <githubUrl> [--response "..."] [--note "Criterion=..."] [--max-files n] [--out file.json]');
    process.exitCode = 2;
    return;
  }

  console.log(`Mode: ${isMockAi() ? 'MOCK_AI (no Gemini calls)' : 'REAL Gemini calls'}`);
  const ctx = await getRepoContext(args.url);
  if (!ctx) throw new Error('Invalid GitHub URL');
  console.log(`Repo: ${ctx.owner}/${ctx.repo} @ ${ctx.branch}${ctx.subpath ? ` /${ctx.subpath}` : ''}`);

  const files = selectCodeFiles(await fetchRepoTree(ctx), ctx, args.maxFiles);
  const codeFiles = await fetchCodeFiles(ctx, files);
  if (!codeFiles.length) throw new Error('No reviewable code files found in this repository.');
  console.log(`Files: ${codeFiles.length} downloaded (of ${files.length} selected)\n`);

  const { results, meta } = await runReview(codeFiles, { label: 'try-review' });

  console.log(`\n${pad('Criterion', 24)} ${pad('Status', 11)} ${pad('A1', 3)} ${pad('A2', 3)} ${pad('Final', 6)} ${pad('Severity', 9)} ${pad('Findings', 9)} Rounds`);
  for (const r of results) {
    console.log(`${pad(r.category, 24)} ${pad(r.status, 11)} ${pad(r.scores.agent1, 3)} ${pad(r.scores.agent2, 3)} ${pad(r.rating, 6)} ${pad(r.severity || '-', 9)} ${pad(r.findings.length, 9)} ${r.rounds.length}`);
  }
  console.log(`\nAgreed ${meta.agreed}/${results.length}, ${meta.rounds} rounds, ${meta.geminiCalls} Gemini calls, ${meta.codeChars} code chars per agent`);

  const output = { repo: args.url, firstReview: results, argumentLog: meta, reviewerResponse: null, secondReview: null };

  const input = normalizeReviewerInput({ general: args.response, perCriterion: args.notes });
  if (input) {
    const unknown = Object.keys(args.notes).filter(n => !CRITERIA_NAMES.some(c => c.toLowerCase() === n.toLowerCase()));
    if (unknown.length) console.warn(`Ignored notes for unknown criteria: ${unknown.join(', ')}`);

    const snippets = buildSnippets(codeFiles, [results], new Set(CRITERIA_NAMES));
    const second = await runSecondReview(results, input, snippets);
    output.reviewerResponse = input;
    output.secondReview = second;

    console.log(`\nSecond review (overall ${second.overallRating} / 5):\n${second.summary}\n`);
    for (const c of second.criteria) {
      const change = c.previousRating !== c.rating ? `${c.previousRating} -> ${c.rating}` : `${c.rating}`;
      console.log(`${pad(c.category, 24)} ${pad(change, 7)} ${c.reviewerInputApplied ? 'reviewer input applied' : ''}`);
    }
  }

  if (args.out) {
    fs.writeFileSync(args.out, JSON.stringify(output, null, 2));
    console.log(`\nFull result written to ${args.out}`);
  }
}

// exitCode instead of process.exit(): exiting while fetch handles are closing crashes Node on Windows
main().catch(err => {
  console.error(`\nFAILED: ${err.message}`);
  process.exitCode = 1;
});
