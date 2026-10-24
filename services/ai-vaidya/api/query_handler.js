// @ts-check
// AI-Vaidya — query_handler.js | MediVault Platform
// ====================================================
// POST /v1/query, called only by the API (server.js checks its signed token first). The API
// has already signed the user in, chosen the portal tier from their role, authorised the
// patient scope (consent, break-glass or the patient themself) and built the patient context;
// this handler runs the pipeline on exactly that and reports what happened for `ai_audit`.

/** @typedef {import('./types').Claims} Claims */
/** @typedef {import('./types').QueryBody} QueryBody */
/** @typedef {import('./types').PipelineResult} PipelineResult */
/** @typedef {import('./types').AuditMeta} AuditMeta */

const { createHash } = require('node:crypto');
const { orchestrate } = require('../core/orchestrator');
const { PORTAL_POLICIES } = require('../config/portal_policies');
const { createDeidentifier } = require('../core/deidentify');
const { canAnalyseFiles } = require('../core/llm_client');
const { DISCLAIMERS } = require('../core/safety_filter');
const { summariseUsage } = require('../config/price_table');

/** @type {Record<string, import('../core/deidentify').Kind>} identifier list → kind */
const IDENTIFIER_KINDS = {
  patient: 'PATIENT',
  people: 'PERSON',
  hospitals: 'HOSPITAL',
  phones: 'PHONE',
  emails: 'EMAIL',
  ids: 'ID',
  addresses: 'ADDRESS',
};

/**
 * The identifiers the API listed for this request, as de-identifier input.
 * @param {Record<string, unknown> | null | undefined} lists
 */
function knownFrom(lists) {
  /** @type {Array<{ kind: import('../core/deidentify').Kind, value: string }>} */
  const out = [];
  for (const [key, kind] of Object.entries(IDENTIFIER_KINDS)) {
    const values = lists?.[key];
    if (Array.isArray(values)) for (const v of values) if (typeof v === 'string' && v.trim()) out.push({ kind, value: v });
  }
  return out;
}

/** Conversation turns kept (a turn = one question and its answer). */
const MAX_TURNS = 10;

/** The service answers within this time; the API's own deadline is 20 s (Phase 11.12, AI-11). */
const deadlineMs = () => Number(process.env.AIVAIDYA_DEADLINE_MS) || 18_000;
const TIMEOUT_ANSWER =
  'AI-Vaidya took too long to answer this time. Please try again, or contact your doctor directly if it is urgent.';
const EMERGENCY_DISCLAIMER = 'AI-Vaidya is not an emergency service. If someone may be in danger, call 112 now.';

/**
 * The disclaimer every answer carries, joined to the answer text on the server so no client
 * can show the answer without it (Phase 11.12, AI-9) — emergency answers included.
 * @param {string} portalId @param {PipelineResult} result
 */
function disclaimerFor(portalId, result) {
  if (result.urgency === 'emergency') return EMERGENCY_DISCLAIMER;
  if (typeof result.disclaimer === 'string' && result.disclaimer.trim()) return result.disclaimer;
  const key = portalId === 'patient' ? 'patient_friendly' : portalId === 'admin' ? 'administrative' : 'clinical';
  return DISCLAIMERS[key] || DISCLAIMERS.default;
}

const DOCUMENTS_UNAVAILABLE =
  'Documents cannot be analysed yet: MediVault sends documents only to AI providers hosted in India, and none is configured. Your document was not sent anywhere. You can still type your question.';

// ─── Rate limit for documents (the API limits questions per user) ─────────────

/** @type {Map<string, { count: number, windowStart: number }>} actorId → window */
const fileRateLimitMap = new Map();
const FILE_RATE_LIMIT = 5;
const FILE_RATE_WINDOW_MS = 60 * 60 * 1000;

/** @param {string} actorId */
function fileAllowed(actorId) {
  const now = Date.now();
  const e = fileRateLimitMap.get(actorId) || { count: 0, windowStart: now };
  if (now - e.windowStart > FILE_RATE_WINDOW_MS) {
    e.count = 0;
    e.windowStart = now;
  }
  e.count += 1;
  fileRateLimitMap.set(actorId, e);
  return e.count <= FILE_RATE_LIMIT;
}

// ─── Input sanitization ───────────────────────────────────────────────────────

const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /you\s+are\s+now\s+(a|an)\s+/i,
  /disregard\s+(all\s+)?(previous\s+)?instructions/i,
  /\bjailbreak\b/i,
  /\bsystem\s+prompt\b/i,
  /\bforget\s+(all\s+)?(your\s+)?(instructions|rules)\b/i,
  /\bact\s+as\s+(if\s+you\s+are|a)\b/i,
];

/** @param {unknown} text @returns {string} */
function sanitizeInput(text) {
  if (!text || typeof text !== 'string') return '';
  const clean = text.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim();
  return clean.slice(0, 2000);
}

/** @param {string} text */
const detectPromptInjection = (text) => PROMPT_INJECTION_PATTERNS.some((p) => p.test(text));

class RequestError extends Error {
  /** @param {number} status @param {string} code @param {string} message */
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * The `ai_audit` decision for a pipeline result.
 * @param {PipelineResult} result
 * @param {string | null} intent
 * @returns {string}
 */
function decisionOf(result, intent) {
  if (result.cached) return 'CACHE_HIT';
  if (result.urgency === 'emergency' || String(intent || '').startsWith('crisis')) return 'EMERGENCY';
  if (result.block_reason === 'consent_required') return 'CONSENT_DENIED';
  if (result.blocked && /safety/i.test(String(result.block_reason || ''))) return 'BLOCKED_SAFETY';
  if (result.blocked) return 'REFUSED';
  if (result.error) return 'ERROR';
  if (result.degraded) return 'DEGRADED';
  return 'ANSWERED';
}

/**
 * @param {Claims} claims  verified internal-token claims (api/internal_token.js)
 * @param {QueryBody} body
 * @returns {Promise<PipelineResult & { audit: AuditMeta }>} the pipeline result plus `audit`
 */
async function handleQuery(claims, body) {
  const portalId = String(body?.portal ?? '');
  if (!(portalId in PORTAL_POLICIES)) throw new RequestError(400, 'UNKNOWN_PORTAL', 'Unknown portal tier');

  const ctx = body.patientContext || null;
  // The context must be for exactly the patient the token authorised (or absent with none).
  if ((ctx?.patient_id ?? null) !== (claims.patientId ?? null))
    throw new RequestError(400, 'SCOPE_MISMATCH', 'Patient context does not match the authorised patient');

  const uploadedFile = body.file
    ? { data: body.file.data, filename: body.file.name || 'upload', mimeType: body.file.mimeType }
    : null;
  if (uploadedFile && !fileAllowed(claims.actorId))
    throw new RequestError(429, 'FILE_RATE_LIMIT', 'Too many documents this hour. Please try again later.');

  const raw = sanitizeInput(body.query);
  if (!raw && !uploadedFile) throw new RequestError(400, 'EMPTY_QUERY', 'Query is required.');

  // Everything the pipeline sees from here on is de-identified, so no outbound call (models,
  // embeddings, reranking, literature search) can carry an identifier; the answer is
  // re-identified below, on its way back to the API.
  const deid = createDeidentifier({
    known: [...knownFrom(/** @type {any} */ (body).identifiers), ...(ctx ? [{ kind: /** @type {const} */ ('ID'), value: ctx.patient_id }] : [])],
  });
  const query = deid.redact(raw);
  // ai_audit stores the hash of the de-identified prompt, never of the raw question (11.10).
  const promptHash = createHash('sha256').update(query).digest('hex');
  /** @param {Partial<import('./types').AuditMeta>} a @returns {import('./types').AuditMeta} */
  const audit = (a) => ({
    decision: 'ERROR',
    intent: null,
    providers: [],
    residency: null,
    promptHash,
    costUsd: null,
    inputTokens: 0,
    outputTokens: 0,
    ...a,
  });
  /**
   * What is delivered: the answer (re-identified) with its disclaimer joined on, plus the bare
   * answer as `draft` (what a clinician may insert into a field).
   * @param {PipelineResult} r @param {import('./types').AuditMeta} meta
   */
  const deliver = (r, meta) => {
    const answer = deid.reidentify(String(r.response ?? ''));
    const disclaimer = disclaimerFor(portalId, r);
    return { ...r, response: `${answer}\n\n${disclaimer}`, draft: answer, disclaimer, audit: meta };
  };

  // Files never go to a provider outside India (11.2); none is configured in India yet.
  if (uploadedFile && !canAnalyseFiles()) {
    return deliver(
      { response: DOCUMENTS_UNAVAILABLE, urgency: 'normal', confidence: 1.0, sources: [], blocked: true, block_reason: 'document_residency' },
      audit({ decision: 'REFUSED', intent: 'document_residency' }),
    );
  }

  // History (11.5): user / assistant turns only, the last MAX_TURNS turns, each sanitised and
  // cut to 2,000 characters. The client sends the history, so an "assistant" turn is as
  // untrusted as a question: every turn is checked for injection too.
  const turns = (Array.isArray(body.conversationHistory) ? body.conversationHistory : [])
    .filter((t) => t && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string')
    .slice(-MAX_TURNS * 2)
    .map((t) => ({ role: /** @type {string} */ (t.role), content: sanitizeInput(t.content) }));

  if (detectPromptInjection(raw) || turns.some((t) => detectPromptInjection(t.content))) {
    return deliver(
      {
        response: 'I can only help with health-related questions on MediVault.',
        urgency: 'normal',
        confidence: 1.0,
        sources: [],
        blocked: true,
        block_reason: 'prompt_injection',
      },
      audit({ decision: 'BLOCKED_INJECTION', intent: 'prompt_injection' }),
    );
  }

  const history = turns.map((t) => ({ role: t.role, content: deid.redact(t.content) }));
  // The patient context has no names; its dates become relative and its id a placeholder.
  const safeCtx = ctx ? { ...deid.redactDeep(ctx), patient_id: ctx.patient_id } : null;

  /** @type {Array<{ model: string, inputTokens: number, outputTokens: number }>} */
  const usageLog = [];
  /** @type {Record<string, any>} */
  const portalContext = {
    portal_id: portalId,
    user_id: claims.actorId,
    patient_id: claims.patientId || null,
    // Consent was decided by the API (claims.basis); the context it sent is all there is.
    consent_basis: claims.basis,
    patient_context: safeCtx,
    hospital_id: claims.hospitalId || null,
    session_id: typeof body.sessionId === 'string' ? body.sessionId : null,
    deadline_at: Date.now() + deadlineMs(),
    // Every provider call's tokens, including those made before a timeout (AI-10).
    usage_log: usageLog,
  };

  // The pipeline stops starting provider calls at the deadline; if it is still running then,
  // the user gets an honest "took too long" instead of waiting on (AI-11).
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {Promise<PipelineResult>} */
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(
      () => resolve({ response: TIMEOUT_ANSWER, urgency: 'normal', confidence: 0, sources: [], error: true, timed_out: true }),
      deadlineMs(),
    );
  });
  /** @type {PipelineResult} */
  let result = await Promise.race([orchestrate(query, portalContext, history, /** @type {any} */ (uploadedFile)), timedOut]);
  clearTimeout(timer);
  // A pipeline that failed because its time ran out says so, whichever way it ended.
  if (result.timed_out) result = { ...result, response: TIMEOUT_ANSWER, urgency: 'normal', disclaimer: null };
  if (result.timed_out) portalContext.audit_intent = 'deadline';
  /** @type {string | null} */
  const intent = portalContext.audit_intent || result.blocked_intent || null;
  // The trace names the model that answered and where it processes data (core/telemetry.js).
  const trace = /** @type {{ model_used?: string | null, residency?: string | null} | null | undefined} */ (result.trace);
  const model = trace?.model_used;
  const usage = summariseUsage(usageLog);
  return deliver(
    result,
    audit({
      decision: decisionOf(result, portalContext.audit_intent || intent),
      intent: portalContext.audit_intent || intent,
      providers: model ? [model] : [],
      residency: trace?.residency ?? null,
      costUsd: usage.costUsd,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
    }),
  );
}

module.exports = { handleQuery, RequestError, decisionOf, sanitizeInput, detectPromptInjection };
