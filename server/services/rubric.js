/**
 * The 13 review criteria and the 1-5 scoring rubric.
 *
 * Single source of truth for the server: the agents' prompts and the result
 * validation both read from here. The client mirrors the names in
 * client/src/components/Workspace/workspaceConstants.js (matched case-insensitively).
 */

const CRITERIA = [
  { name: 'Implementation', focus: 'Does the code do what it is required to do? Missing, partial or wrong features.' },
  { name: 'Efficiency', focus: 'Wasted work: redundant computation, needless loops, repeated I/O or network calls.' },
  { name: 'Simplicity', focus: 'Unnecessary complexity, over-engineering, convoluted control flow.' },
  { name: 'Modularity', focus: 'Separation of concerns, cohesion, coupling, duplicated logic that should be shared.' },
  { name: 'Bugs and errors', focus: 'Logic errors, wrong conditions, off-by-one, race conditions, crashes on valid input.' },
  { name: 'Error handling', focus: 'Failures caught and reported sensibly; no swallowed errors or unhandled rejections.' },
  { name: 'Testing', focus: 'Presence, coverage and quality of automated tests.' },
  { name: 'Usability', focus: 'How easy the software is to use: clear UI/CLI/API, helpful messages, sensible defaults.' },
  { name: 'Documentation', focus: 'README, setup instructions, comments where needed, API descriptions.' },
  { name: 'Ethics and transparency', focus: 'Privacy, handling of personal data, honest behaviour toward users, disclosure of AI or tracking.' },
  { name: 'Security', focus: 'Injection, secrets in code, missing auth or validation, unsafe dependencies.' },
  { name: 'Performance', focus: 'Runtime speed and resource use at realistic scale: blocking calls, memory, queries.' },
  { name: 'Readability', focus: 'Naming, formatting, structure, consistency; easy for another developer to follow.' }
];

const CRITERIA_NAMES = CRITERIA.map(c => c.name);

const SCORE_SCALE = {
  1: 'Serious problems: the criterion is badly violated, with high-severity issues that must be fixed.',
  2: 'Major problems: several significant issues, or one high-severity issue.',
  3: 'Acceptable: works, but with clear medium-severity issues worth fixing.',
  4: 'Good: only minor, low-severity issues.',
  5: 'No real issues: nothing meaningful to fix for this criterion.'
};

const SEVERITY_LEVELS = ['high', 'medium', 'low'];

// Case-insensitive lookup so AI output like "bugs and Errors" still maps to the canonical name.
function normalizeCriterionName(name) {
  if (typeof name !== 'string') return null;
  const lower = name.trim().toLowerCase();
  return CRITERIA_NAMES.find(n => n.toLowerCase() === lower) || null;
}

// Plain-text rubric block embedded in agent prompts.
function rubricText() {
  const scale = Object.entries(SCORE_SCALE).map(([score, text]) => `  ${score} = ${text}`).join('\n');
  const criteria = CRITERIA.map((c, i) => `  ${i + 1}. ${c.name}: ${c.focus}`).join('\n');
  return `CRITERIA (use exactly these names):\n${criteria}\n\nSCORE SCALE (integer 1-5):\n${scale}\n\nSEVERITY of each finding: high | medium | low.`;
}

module.exports = { CRITERIA, CRITERIA_NAMES, SCORE_SCALE, SEVERITY_LEVELS, normalizeCriterionName, rubricText };
