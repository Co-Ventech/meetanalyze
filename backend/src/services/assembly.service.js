require('../utils/dns-resolver');

const { MEETING_PROMPT, ACTION_ITEMS_PROMPT } = require('../constants/prompt');
const { numberTranscript } = require('../utils/transcript');

/**
 * AssemblyAI LLM Gateway service.
 * Transcription comes from Google Meet captions; AssemblyAI is only used for the LLM analysis.
 */

const GATEWAYS = [
  'https://llm-gateway.assemblyai.com/v1/chat/completions',
  'https://llm-gateway.eu.assemblyai.com/v1/chat/completions',
];

// Strongest first. The current AssemblyAI plan only has access to qwen3.5-4b-32k-fast, which is far
// less reliable on long caption transcripts; upgrading the plan makes the stronger models kick in
// automatically. Override with LLM_MODELS="a,b,c".
const MODELS = (process.env.LLM_MODELS || 'claude-sonnet-4-6,gpt-5.5,gemini-3.6-flash,qwen3.5-4b-32k-fast')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);

// Reasoning models reject a temperature parameter.
const supportsTemperature = (model) => !/^(gpt-5|claude-sonnet-5|claude-opus-4-7|o\d)/.test(model);

const SENTIMENTS = ['positive', 'mixed', 'negative', 'neutral'];

// The gateway defaults to max_tokens=1000, which can truncate the report mid-JSON.
const MAX_TOKENS = 4000;
// Retry the same model once on malformed JSON or a transient error.
const ATTEMPTS_PER_MODEL = 2;

const asString = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v));
const asStringArray = (v) => (Array.isArray(v) ? v.map(asString).filter(Boolean) : []);

/** Extract the first JSON object from a model reply (handles ```json fences and stray prose). */
const extractJson = (content) => {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : content;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('Model reply did not contain a JSON object');
  const json = body.slice(start, end + 1);
  try {
    return JSON.parse(json);
  } catch (err) {
    // Light repair for common small-model mistakes: trailing commas and smart quotes as delimiters
    const repaired = json
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/[“”]/g, '"');
    try {
      return JSON.parse(repaired);
    } catch {
      throw err;
    }
  }
};

/** Map the model's line-number citations to transcript turn ids, dropping numbers that don't exist. */
const toTurnIds = (evidence, lineToTurnId) => {
  const ids = [];
  for (const n of Array.isArray(evidence) ? evidence : []) {
    const id = lineToTurnId.get(typeof n === 'number' ? n : parseInt(n, 10));
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
};

// Proposing or agreeing the next meeting is shown as the next step, not as an action item.
const SCHEDULING_TASK = /^(schedule|set up|book|arrange|hold|have|attend|join|plan)\b.*\b(meeting|call|discussion|sync|session)\b/i;
const MENTIONS_INVITE = /\binvit/i;

const normalizeKey = (task) => task.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

const STOP_WORDS = new Set(['with', 'that', 'this', 'from', 'have', 'will', 'would', 'could', 'should', 'your', 'their',
  'about', 'into', 'them', 'they', 'there', 'what', 'when', 'which', 'also', 'some', 'like', 'just', 'make', 'sure']);
// Crude stem so "invitation"/"invite" and "prepare"/"preparing" match.
const contentWords = (s) => normalizeKey(s).split(' ').filter((w) => w.length > 3 && !STOP_WORDS.has(w)).map((w) => w.slice(0, 5));
const overlap = (taskWords, text) => {
  const words = new Set(contentWords(text));
  return taskWords.filter((w) => words.has(w)).length;
};

/**
 * The model's line citations are sometimes off by a line or two. Point each item at the line whose
 * wording actually matches the task (preferring the owner's own lines), and report whether any line
 * supports it at all.
 */
const anchorToTranscript = (item, lines) => {
  const taskWords = [...new Set(contentWords(item.task))];
  if (!taskWords.length || !lines?.length) return { evidence: item.evidence, supported: !!item.evidence.length };
  const byId = new Map(lines.map((l) => [l.id, l]));
  const owner = item.owner.toLowerCase();
  const score = (l) => overlap(taskWords, l.text) + (l.speaker.toLowerCase() === owner ? 0.5 : 0);

  const citedBest = Math.max(0, ...item.evidence.map((id) => (byId.has(id) ? score(byId.get(id)) : 0)));
  let best = null;
  for (const l of lines) if (!best || score(l) > score(best)) best = l;
  // One shared word is coincidence ("workshop" vs "works"); require two, or all of a one-word task.
  const needed = Math.min(2, taskWords.length);
  if (!best || overlap(taskWords, best.text) < needed) return { evidence: [], supported: false };

  if (score(best) <= citedBest) return { evidence: item.evidence, supported: true };
  // Keep cited lines that also support the task (e.g. the request and the acceptance), plus the best line.
  const keep = item.evidence.filter((id) => byId.has(id) && overlap(taskWords, byId.get(id).text) > 0);
  const ids = [...new Set([best.id, ...keep])];
  const order = new Map(lines.map((l, i) => [l.id, i]));
  return { evidence: ids.sort((a, b) => order.get(a) - order.get(b)), supported: true };
};

/**
 * Validate the action-item reply. Items must be traceable to a transcript line whose wording
 * matches the task; anything else is treated as invented and dropped.
 */
const normalizeActionItems = (raw, lineToTurnId, lines = []) => {
  const items = [];
  for (const a of Array.isArray(raw?.actionItems) ? raw.actionItems : []) {
    const item = {
      task: asString(a?.task),
      owner: asString(a?.owner) || 'Unassigned',
      due: asString(a?.due),
      evidence: toTurnIds(a?.lines ?? a?.evidence ?? (a?.line != null ? [a.line] : []), lineToTurnId),
    };
    if (!item.task) continue;
    const anchored = anchorToTranscript(item, lines);
    if (!anchored.supported || !anchored.evidence.length) continue;
    item.evidence = anchored.evidence;
    if (SCHEDULING_TASK.test(item.task) && !MENTIONS_INVITE.test(item.task)) continue;
    item.task = item.task.charAt(0).toUpperCase() + item.task.slice(1);

    // Same owner, overlapping citations or the same wording: one task reported twice. Keep one, merge the rest.
    const dup = items.find((o) => o.owner.toLowerCase() === item.owner.toLowerCase() &&
      (normalizeKey(o.task) === normalizeKey(item.task) || o.evidence.some((id) => item.evidence.includes(id)) &&
        normalizeKey(o.task).split(' ').filter((w) => w.length > 3 && normalizeKey(item.task).includes(w)).length >= 2));
    if (dup) {
      for (const id of item.evidence) if (!dup.evidence.includes(id)) dup.evidence.push(id);
      if (!dup.due && item.due) dup.due = item.due;
      continue;
    }
    items.push(item);
  }
  return items;
};

/** Validate the report reply (verdict, summary, next step) into insight version 2. */
const normalizeReport = (raw, lineToTurnId) => {
  if (raw?.error) throw new Error(asString(raw.error));

  const summary = (Array.isArray(raw?.summary) ? raw.summary : typeof raw?.summary === 'string' ? [raw.summary] : [])
    .map((s) => (typeof s === 'string' ? { text: s.trim(), evidence: [] } : { text: asString(s?.text), evidence: toTurnIds(s?.evidence, lineToTurnId) }))
    .filter((s) => s.text);
  const verdict = asString(raw?.verdict);
  if (!verdict && !summary.length) throw new Error('Model reply was missing the verdict and summary');

  const next = raw?.nextStep;
  const nextText = typeof next === 'string' ? next.trim() : asString(next?.text);
  const sentiment = asString(raw?.sentiment).toLowerCase();

  return {
    verdict,
    sentiment: SENTIMENTS.includes(sentiment) ? sentiment : 'neutral',
    summary,
    nextStep: nextText ? { text: nextText, evidence: toTurnIds(next?.evidence, lineToTurnId) } : null,
    limitations: asStringArray(raw?.limitations),
  };
};

const callModel = async (gatewayUrl, model, apiKey, systemPrompt, userContent) => {
  const response = await fetch(gatewayUrl, {
    method: 'POST',
    headers: { 'Authorization': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      max_tokens: MAX_TOKENS,
      ...(supportsTemperature(model) ? { temperature: 0 } : {}),
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
    }),
  });
  if (!response.ok) {
    const body = await response.text();
    const err = new Error(`HTTP ${response.status}: ${body}`);
    err.retryable = response.status >= 500 || response.status === 429;
    err.noAccess = response.status === 400 && /does not have access|not supported/i.test(body);
    throw err;
  }
  const choice = (await response.json())?.choices?.[0];
  const content = choice?.message?.content;
  if (!content || !content.trim()) throw Object.assign(new Error(`Empty content returned by model ${model}`), { retryable: true });
  if (choice.finish_reason === 'length') throw Object.assign(new Error(`Reply from ${model} was cut off at the token limit`), { retryable: true });
  return content;
};

// Gateway/model pairs the account can't use. Remembered for the life of the process so every
// analysis doesn't first spend several requests rediscovering it.
const unavailable = new Set();

/** Run one prompt against the gateway/model candidates in order until `parse` accepts a reply. */
const runWithFallback = async (apiKey, systemPrompt, userContent, parse) => {
  const attemptErrors = [];
  for (const gatewayUrl of GATEWAYS) {
    for (const model of MODELS) {
      const key = `${gatewayUrl}|${model}`;
      if (unavailable.has(key)) continue;
      for (let attempt = 1; attempt <= ATTEMPTS_PER_MODEL; attempt++) {
        try {
          const content = await callModel(gatewayUrl, model, apiKey, systemPrompt, userContent);
          return { model, result: parse(extractJson(content)) };
        } catch (err) {
          attemptErrors.push(`[${model} @ ${gatewayUrl} #${attempt}]: ${err.message}`);
          console.warn(`[AssemblyAI] LLM attempt ${attempt} with ${model} on ${gatewayUrl} failed (${err.message.slice(0, 200)}).`);
          if (err.noAccess) unavailable.add(key);
          // Malformed JSON or a transient error is worth one more try; an unavailable model is not.
          const retryable = err.retryable || err instanceof SyntaxError || /JSON|missing the verdict/.test(err.message);
          if (!retryable) break;
        }
      }
    }
  }
  throw new Error(`All LLM Gateway candidates failed: ${attemptErrors.join('; ')}`);
};

/**
 * Generate the meeting report: how the meeting went (verdict, summary with decisions, next step)
 * and the action items. Runs as two focused requests in parallel.
 * @param {Array} turns transcript turns (with unique ids)
 * @returns {Promise<{model: string, insight: object}>}
 */
const generateMeetingInsight = async (turns) => {
  const apiKey = (process.env.ASSEMBLYAI_API_KEY || '').trim();
  if (!apiKey) throw new Error('ASSEMBLYAI_API_KEY is not configured in backend/.env');

  const { text, lineToTurnId, lines } = numberTranscript(turns);
  if (!text.trim()) throw new Error('Transcript text is required to generate meeting insights.');
  const transcriptBlock = `<transcript>\n${text}\n</transcript>`;

  const [report, actions] = await Promise.all([
    runWithFallback(apiKey, MEETING_PROMPT, `Write the report for this meeting. Reply with the JSON object only.\n\n${transcriptBlock}`,
      (raw) => normalizeReport(raw, lineToTurnId)),
    runWithFallback(apiKey, ACTION_ITEMS_PROMPT, `List the action items from this meeting. Reply with the JSON object only.\n\n${transcriptBlock}`,
      (raw) => normalizeActionItems(raw, lineToTurnId, lines)),
  ]);

  return {
    model: report.model === actions.model ? report.model : `${report.model} + ${actions.model}`,
    insight: { version: 2, ...report.result, actionItems: actions.result },
  };
};

module.exports = {
  generateMeetingInsight,
  normalizeReport,
  normalizeActionItems,
  extractJson,
};
