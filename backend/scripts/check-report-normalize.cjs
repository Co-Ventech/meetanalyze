// Offline checks for how model replies are validated into a meeting report (no LLM calls, no DB).
// Usage: node scripts/check-report-normalize.cjs
const assert = require('node:assert/strict');
const { normalizeActionItems, normalizeReport } = require('../src/services/assembly.service');
const { numberTranscript } = require('../src/utils/transcript');

const turns = [
  ['Talha', 'Can we see a proof of concept before committing?'],
  ['Salik', 'Absolutely. Could you share your API documentation and critical user journeys before our next meeting? I\'ll prepare a proposed scope, technical approach and commercial proposal.'],
  ['Talha', 'Sure, I\'ll share everything by tomorrow. Can we schedule the next meeting for Friday at 3 PM?'],
  ['Salik', 'Friday at 3 PM works perfectly. I\'ll send you a calendar invitation along with a summary of today\'s discussion.'],
].map(([speaker, text], i) => ({ id: `cap_${i}`, speaker, text, timestamp: `10:0${i} AM` }));

const { lineToTurnId, lines } = numberTranscript(turns);
let passed = 0;
const check = (name, fn) => {
  fn();
  passed++;
  console.log(`PASS  ${name}`);
};

const items = normalizeActionItems({
  actionItems: [
    // cited on the wrong line (2 instead of 4): must be re-anchored to line 4
    { lines: [2], owner: 'Salik', task: 'send a calendar invitation', due: '' },
    // request on line 2, accepted with a deadline on line 3, reported twice: must merge
    { lines: [2], owner: 'Talha', task: 'Share API documentation and critical user journeys', due: '' },
    { lines: [3], owner: 'Talha', task: 'share API documentation and user journeys', due: 'by tomorrow' },
    // agreeing the next meeting is the next step, not an action item
    { lines: [3], owner: 'Talha', task: 'Schedule the next meeting for Friday at 3 PM', due: '' },
    // nothing in the transcript supports this: invented, must be dropped
    { lines: [1], owner: 'Salik', task: 'Book flights to Dubai for the onsite workshop', due: '' },
    // cites a line that doesn't exist and has no matching wording: dropped
    { lines: [99], owner: 'Mario', task: 'Deliver rate matrices via WhatsApp', due: '' },
    { lines: [2], owner: 'Salik', task: 'prepare a proposed scope, technical approach and commercial proposal', due: '' },
  ],
}, lineToTurnId, lines);

check('mis-cited item is re-anchored to the line that says it', () => {
  const invite = items.find((a) => /calendar/i.test(a.task));
  assert.deepEqual(invite.evidence, ['cap_3']);
  assert.equal(invite.task, 'Send a calendar invitation');
});
check('duplicate request/acceptance merges into one item with the deadline', () => {
  const share = items.filter((a) => a.owner === 'Talha');
  assert.equal(share.length, 1);
  assert.equal(share[0].due, 'by tomorrow');
  assert.ok(share[0].evidence.includes('cap_1') && share[0].evidence.includes('cap_2'));
});
check('scheduling the next meeting is not an action item', () => {
  assert.ok(!items.some((a) => /schedule/i.test(a.task)));
});
check('items with no support in the transcript are dropped', () => {
  assert.ok(!items.some((a) => /flights|rate matrices/i.test(a.task)));
});
check('correctly cited items are kept as cited', () => {
  const prep = items.find((a) => /proposal/i.test(a.task));
  assert.deepEqual(prep.evidence, ['cap_1']);
  assert.equal(items.length, 3);
});

check('report keeps valid citations and drops unknown line numbers', () => {
  const r = normalizeReport({
    verdict: 'Positive: proof of concept agreed.',
    sentiment: 'Positive',
    summary: [{ text: 'They agreed on a proof of concept.', evidence: [1, 42] }, 'Plain sentence.'],
    nextStep: { text: 'Friday 3 PM', evidence: [4] },
    limitations: [],
  }, lineToTurnId);
  assert.equal(r.sentiment, 'positive');
  assert.deepEqual(r.summary[0].evidence, ['cap_0']);
  assert.deepEqual(r.summary[1], { text: 'Plain sentence.', evidence: [] });
  assert.deepEqual(r.nextStep.evidence, ['cap_3']);
});
check('report without verdict or summary is rejected', () => {
  assert.throws(() => normalizeReport({ sentiment: 'neutral' }, lineToTurnId), /missing the verdict/);
});
check('model refusal (non-English) surfaces as an error', () => {
  assert.throws(() => normalizeReport({ error: 'Only English meeting transcripts are supported.' }, lineToTurnId), /Only English/);
});

console.log(`\n${passed} checks passed`);
