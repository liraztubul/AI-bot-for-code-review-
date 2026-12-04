/**
 * The 13 fixed review criteria shown in the scorecard checklist.
 * The ids (1-13) are persisted in the project's `checkedChecklistIds`, and the
 * category names must match the criteria the server returns from `/analyze`
 * (case-insensitively; see server/services/rubric.js) so findings line up with their row.
 */
export const INITIAL_CHECKLIST = [
  { id: 1, category: 'Implementation', checked: false },
  { id: 2, category: 'Efficiency', checked: false },
  { id: 3, category: 'Simplicity', checked: false },
  { id: 4, category: 'Modularity', checked: false },
  { id: 5, category: 'Bugs and errors', checked: false },
  { id: 6, category: 'Error handling', checked: false },
  { id: 7, category: 'Testing', checked: false },
  { id: 8, category: 'Usability', checked: false },
  { id: 9, category: 'Documentation', checked: false },
  { id: 10, category: 'Ethics and transparency', checked: false },
  { id: 11, category: 'Security', checked: false },
  { id: 12, category: 'Performance', checked: false },
  { id: 13, category: 'Readability', checked: false },
];

// Scores are on a 1-5 scale (server/services/rubric.js).
export const MAX_SCORE = 5;

// Display names of the two review agents (server/services/agents.js).
export const AGENT_LABELS = { agent1: 'Strict Reviewer', agent2: 'Skeptic' };

// Builds the per-criterion part of the reviewer's response from the checklist notes
// and the "false detection" marks, as { [criterion]: text }.
export function buildPerCriterionInput(overrides = {}) {
  const perCriterion = {};
  for (const [category, o] of Object.entries(overrides)) {
    const parts = [];
    if (o?.isNonIssue) parts.push('I mark the AI findings for this criterion as a false detection.');
    if (o?.comment?.trim()) parts.push(o.comment.trim());
    if (parts.length) perCriterion[category] = parts.join(' ');
  }
  return perCriterion;
}
