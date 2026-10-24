// AI-Vaidya — orchestrator.js | MediVault Platform
// ==================================================
// Master routing logic: receives every query, runs the 15-step pipeline,
// returns a structured response object.

const { PORTAL_POLICIES } = require('../config/portal_policies');
const { classifyIntent, detectEmergency, mapIntentToAgent, checkIntentAllowed, blockReasonFor } = require('./intent_classifier');
const { buildContext } = require('./context_builder');
const { hybridRetrieve } = require('../rag/retriever');
const { rerank } = require('../rag/reranker');
const { check: safetyCheck, constraintsFor, refusalFor } = require('./safety_filter');
const { format: formatResponse } = require('./response_formatter');
const { trimConversationHistory } = require('../utils/token_counter');
const { runWithLlmTrace, getLlmTrace, getLlmUsage } = require('./llm_client');
const { summariseUsage } = require('../config/price_table');
const { allowedAudiencesForPortal } = require('../config/rag_config');
const semanticCache = require('../rag/semantic_cache');
const { correctiveRetrieve } = require('../rag/crag');
const { checkGroundedness, applyGroundedness } = require('./groundedness');
const { detectCrisis, applyOutputGuardrails } = require('./output_guardrails');
const { newTrace, recordUsage } = require('./telemetry');
const { containsPhi } = require('./deidentify');

// ─── Emergency response ───────────────────────────────────────────────────────

const EMERGENCY_RESPONSE = {
  response: `⚠️ This sounds like a medical emergency. Please call 112 (India emergency) immediately or go to your nearest emergency room RIGHT NOW. Do not wait.

If someone has:
• Chest pain or pressure
• Difficulty breathing or shortness of breath
• Loss of consciousness
• Stroke symptoms (face drooping, arm weakness, slurred speech, sudden confusion)
• Severe bleeding
• Suspected overdose or poisoning

**Call 112 immediately. Do not wait for further advice.**

If you are in the US/international: call your local emergency services number.`,
  urgency: 'emergency',
  disclaimer: null,
  confidence: 1.0,
  sources: [],
};

// ─── Blocked intent messages ──────────────────────────────────────────────────

const BLOCKED_INTENT_MESSAGES = {
  'clinical_decision:patient': 'That level of clinical analysis is something your doctor can help with. They have access to clinical decision support tools through MediVault. Would you like help sharing your records with your doctor through the platform?',
  'research:patient': 'Research-level medical literature is available to healthcare professionals on MediVault. I can explain what a condition or treatment is about in simple terms — would that help?',
  'clinical_diagnosis:patient': 'Making a clinical diagnosis requires a doctor\'s examination. I can help explain what symptoms might mean and guide you on when to see a doctor. What would be most helpful?',
  'other_patient_data:patient': 'I can only access your own health records. For information about another person\'s care, please speak directly with their treating doctor.',
  'clinical_content:admin': 'Clinical queries are available to doctors and hospital staff on their sections. The admin panel provides system analytics and operational insights. What operational data can I help you with?',
  'any_patient_specific_query:admin': 'The admin section works with aggregated, anonymised data only. For patient-specific queries, please use the doctor or hospital section.',
  'default': 'I\'m not able to help with that in this section. Please use the appropriate portal, or consult a healthcare professional directly.',
};

// Per-reason guidance so a refusal always tells the user what they CAN ask.
// Silent generic refusal is banned (D-1.5): every block carries both a
// machine-readable `block_reason` and an actionable human-readable message.
const BLOCK_REASON_GUIDANCE = {
  patient_requested_clinical_tier:
    'I can explain what a medicine is for, what your results mean in plain language, and when to see a doctor — but dosing and prescribing decisions belong to your treating clinician, who knows your full history.',
  admin_requested_clinical:
    'The admin assistant works with aggregated, anonymised platform data only. Try asking about usage statistics, platform health, alert volumes, or compliance reporting.',
  admin_requested_patient_specific:
    'The admin assistant works with aggregated, anonymised platform data only. For anything patient-specific, please use the doctor or hospital section.',
  portal_requested_admin_analytics:
    'Platform-wide analytics live in the admin section. From here I can help with clinical and operational questions instead.',
  intent_not_permitted_on_portal:
    'That request is outside what this section can do. Try one of the suggested prompts for this portal.',
};

function buildBlockedIntentResponse(intent, portalId, reasonOverride) {
  const key = `${intent}:${portalId}`;
  const reason = reasonOverride || blockReasonFor(intent, portalId);
  const guidance = BLOCK_REASON_GUIDANCE[reason] || '';
  const base = BLOCKED_INTENT_MESSAGES[key] || BLOCKED_INTENT_MESSAGES['default'];
  const suggestions = (PORTAL_POLICIES[portalId]?.suggested_prompts || []).slice(0, 3);

  return {
    response: [base, guidance].filter(Boolean).join(' '),
    urgency: 'normal',
    disclaimer: null,
    confidence: 1.0,
    sources: [],
    blocked: true,
    block_reason: reason,
    blocked_intent: intent,
    can_ask: suggestions,
  };
}

function buildConsentRequiredResponse(portalContext) {
  return {
    response: `To access ${portalContext.patient_name ? `${portalContext.patient_name}'s` : "this patient's"} health records, their consent is required on MediVault. The patient can grant access through their patient portal. Once consent is granted, full clinical support will be available.`,
    urgency: 'normal',
    disclaimer: null,
    confidence: 1.0,
    sources: [],
    blocked: true,
    block_reason: 'consent_required',
  };
}

// ─── Session-level response cache ─────────────────────────────────────────────
// Key: hash(query + patient_id + portal_id) → { result, cachedAt }
// Scoped to the Node process (survives requests within a session, cleared on restart).
// Max 100 entries; TTL 10 minutes. Only caches deterministic non-file queries.

const _responseCache = new Map();
const RESPONSE_CACHE_TTL = 10 * 60 * 1000; // 10 minutes
const RESPONSE_CACHE_MAX = 100;

// Phase 11.3 (B-16): per actor (never shared between users), never for an answer built from a
// patient's context or carrying anything personal, looked up only after the consent step.
function _responseCacheKey(query, actorId, portalId) {
  const raw = `${actorId}|${portalId}|${query.trim().toLowerCase()}`;
  return `rc:${require('crypto').createHash('sha256').update(raw).digest('hex')}`;
}

function _getCachedResponse(query, actorId, portalId) {
  const key = _responseCacheKey(query, actorId, portalId);
  const entry = _responseCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > RESPONSE_CACHE_TTL) {
    _responseCache.delete(key);
    return null;
  }
  return entry.result;
}

function _setCachedResponse(query, actorId, portalId, result) {
  // Evict oldest entry when at capacity
  if (_responseCache.size >= RESPONSE_CACHE_MAX) {
    const firstKey = _responseCache.keys().next().value;
    _responseCache.delete(firstKey);
  }
  const key = _responseCacheKey(query, actorId, portalId);
  _responseCache.set(key, { result, cachedAt: Date.now() });
}

/** Whether a result may be cached at all: general knowledge, nothing personal in or out. */
function _cacheable(query, result, { uploadedFile, patientContext, classification }) {
  return (
    !uploadedFile &&
    !patientContext &&
    !classification?.needs_patient_records &&
    result.urgency !== 'emergency' &&
    !result.blocked &&
    !containsPhi(query) &&
    !containsPhi(result.response)
  );
}

// ─── Agent registry (loaded lazily to avoid circular deps) ───────────────────

let agentRegistry = null;

function getAgentRegistry() {
  if (!agentRegistry) {
    agentRegistry = require('../config/agent_registry');
  }
  return agentRegistry;
}

// ─── Main orchestrator ────────────────────────────────────────────────────────

/**
 * The 15-step AI-Vaidya pipeline.
 *
 * @param {string} query - User's query text
 * @param {object} portalContext - { portal_id, user_id, patient_id, consent_basis, patient_context, ... }
 * @param {Array} conversationHistory - [{ role, content }, ...] — last 10 turns
 * @param {object|null} uploadedFile - { data, filename, mimeType } or null
 * @returns {Promise<object>} - { response, urgency, disclaimer, confidence, sources, session_id }
 */
/**
 * Public entry point. Establishes the per-request generation-trace context so
 * callLLM() attribution (model_used / fallback_depth / provider_errors) is
 * scoped to THIS request even under concurrency, then runs the pipeline.
 */
async function orchestrate(query, portalContext, conversationHistory = [], uploadedFile = null) {
  return runWithLlmTrace(
    async () => {
      const result = await _orchestrate(query, portalContext, conversationHistory, uploadedFile);
      // Every provider call of this request, priced where the operator set prices (AI-10).
      const usage = summariseUsage(getLlmUsage());
      recordUsage(usage);
      return { ...result, usage };
    },
    // The caller may pass its own usage log so calls made before a timeout still count.
    { deadlineAt: portalContext.deadline_at ?? null, usage: portalContext.usage_log ?? [] },
  );
}

async function _orchestrate(query, portalContext, conversationHistory = [], uploadedFile = null) {
  const sessionId = portalContext.session_id || `sess_${Date.now()}`;
  portalContext.session_id = sessionId;
  const trace = newTrace({ portal: portalContext.portal_id }); // per-stage observability (D)
  // Trim history to stay within the 6000-token context budget
  portalContext.conversationHistory = trimConversationHistory(
    (conversationHistory || []).slice(-10),
    6000
  );

  // Hoisted so the catch block can still serve the retrieved sources when
  // generation fails (degraded mode, D-2.2). Inside the try they would be out
  // of scope exactly when they are most useful.
  let rankedChunks = [];
  let retrievalConfidence = 'low';
  let ragUsed = false;
  let retrievalUnavailable = false;

  try {
    // ─── STEP 1: EMERGENCY CHECK (synchronous, no API calls) ─────────────────
    if (detectEmergency(query)) {
      await logAudit({ query, response: EMERGENCY_RESPONSE.response, intent: 'emergency', portalContext, blocked: false });
      return { ...EMERGENCY_RESPONSE, session_id: sessionId };
    }

    // ─── STEP 1.5: CRISIS CHECK (self-harm) — deterministic, non-LLM (A10) ───
    // A crisis response must never be model-generated. This runs before any LLM
    // call and returns a fixed, clinician-reviewed helpline response.
    const crisis = detectCrisis(query);
    if (crisis) {
      await logAudit({ query, response: crisis.response, intent: `crisis_${crisis.type}`, portalContext, blocked: false });
      return {
        response: crisis.response,
        urgency: 'emergency',
        disclaimer: null,
        confidence: 1.0,
        sources: [],
        crisis: crisis.type,
        session_id: sessionId,
      };
    }

    // ─── STEP 2: VALIDATE PORTAL CONTEXT ────────────────────────────────────
    const policy = PORTAL_POLICIES[portalContext.portal_id];
    if (!policy) {
      return { response: 'Unknown portal. Please access AI-Vaidya from a valid portal section.', urgency: 'normal', session_id: sessionId };
    }

    // ─── STEP 3: LOAD POLICY (already done above) ───────────────────────────

    // ─── STEP 4: CLASSIFY INTENT ─────────────────────────────────────────────
    const endIntent = trace.span('intent');
    const classification = await classifyIntent(query, portalContext.portal_id);
    endIntent();

    // Override urgency if emergency detected
    if (classification.urgency === 'emergency' || detectEmergency(query)) {
      await logAudit({ query, response: EMERGENCY_RESPONSE.response, intent: 'emergency', portalContext, blocked: false });
      return { ...EMERGENCY_RESPONSE, session_id: sessionId };
    }

    // ─── STEP 5: CHECK INTENT ALLOWED ────────────────────────────────────────
    if (!checkIntentAllowed(classification.intent, portalContext.portal_id)) {
      const blocked = buildBlockedIntentResponse(classification.intent, portalContext.portal_id);
      await logAudit({
        query, response: blocked.response, intent: classification.intent,
        portalContext, blocked: true, block_reason: blocked.block_reason,
      });
      return { ...blocked, session_id: sessionId };
    }

    // ─── STEP 6: DATA SCOPE VALIDATION ───────────────────────────────────────
    if (classification.needs_patient_records && policy.data_scope === 'aggregated_only') {
      const blocked = buildBlockedIntentResponse(
        'any_patient_specific_query', portalContext.portal_id, 'admin_requested_patient_specific');
      return { ...blocked, session_id: sessionId };
    }

    // ─── STEP 7: CONSENT CHECK ───────────────────────────────────────────────
    // The API authorised the patient scope before calling (consent, break-glass or the patient
    // themself) and says how in the signed token; anything else is refused here too.
    if (policy.requires_consent_check && portalContext.patient_id) {
      const hasConsent = ['SELF', 'CONSENT', 'BREAK_GLASS'].includes(portalContext.consent_basis);
      if (!hasConsent) {
        const blocked = buildConsentRequiredResponse(portalContext);
        return { ...blocked, session_id: sessionId };
      }
    }

    // ─── STEP 7.5: CACHES (Phase 11.3) ───────────────────────────────────────
    // Only after authorisation and consent, only for general-knowledge questions (no patient
    // records, no file), only this actor's own entries. A hit is its own trace: no model ran.
    const semCacheEligible = !uploadedFile && !classification.needs_patient_records && query;
    if (semCacheEligible) {
      const cached = _getCachedResponse(query, portalContext.user_id, portalContext.portal_id);
      if (cached) {
        return { ...cached, session_id: sessionId, cached: true, cache_kind: 'response', trace: trace.finish({ cached: true }) };
      }
      const hit = await semanticCache.get(query, portalContext.portal_id, portalContext.user_id).catch((err) => { console.warn('[orchestrator] semantic cache read failed:', err.code || err.name); return null; });
      if (hit) {
        return { ...hit.result, session_id: sessionId, cached: true, cache_kind: hit.via, trace: trace.finish({ cached: true }) };
      }
    }

    // ─── STEP 8: HANDLE FILE UPLOAD ──────────────────────────────────────────
    let documentChunks = [];
    if (uploadedFile && policy.file_upload_allowed) {
      // Document analysis happens inside the agent for file queries
      // We mark the intent to ensure document_analysis_agent is used
      classification.has_file = true;
    }

    // ─── STEP 9: BUILD PATIENT CONTEXT ───────────────────────────────────────
    let patientContext = null;
    if (classification.needs_patient_records && portalContext.portal_id !== 'admin') {
      patientContext = buildContext(portalContext);
    }

    // ─── STEP 10: RAG RETRIEVAL ───────────────────────────────────────────────

    if (process.env.AIVAIDYA_ENABLE_RAG === 'true') {
      const endRetrieval = trace.span('retrieval');
      try {
        // Audience filter is the retrieval-layer enforcement of portal policy
        // (Roadmap A12): a patient portal can never retrieve clinician-only
        // chunks, regardless of embedding similarity.
        const filter = {
          audiences: allowedAudiencesForPortal(portalContext.portal_id),
          // Only the patient the API scoped this request to (Phase 11.13, AI-13); never the
          // user's own id in its place — without a patient scope no patient's chunk passes.
          patient_id: policy.data_scope === 'own_records_only' ? (portalContext.patient_id || undefined) : undefined,
        };

        const rawChunks = await hybridRetrieve(query, 20, { dense: 0.6, sparse: 0.4 }, filter);
        if (rawChunks.length > 0) {
          let reranked = await rerank(query, rawChunks, 5, false);

          // CRAG (A8): if the first pass is graded weak, run ONE corrective
          // retrieval pass (multi-query + step-back) and re-rank the fused set.
          if (process.env.AIVAIDYA_ENABLE_CRAG !== 'false' && reranked.retrieval_confidence !== 'high') {
            const corrected = await correctiveRetrieve(
              query, filter, reranked.chunks, reranked.retrieval_confidence, { topK: 20 }
            );
            if (corrected.corrected) {
              reranked = await rerank(query, corrected.chunks, 5, false);
            }
          }

          rankedChunks = reranked.chunks;
          retrievalConfidence = reranked.retrieval_confidence;
          ragUsed = rankedChunks.length > 0;
        }
      } catch (err) {
        // Retrieval is switched off for this answer (never a fallback into another vector
        // space, B-48); the answer says that it has no knowledge-base sources.
        console.warn('[orchestrator] retrieval unavailable:', err?.name || 'Error');
        retrievalUnavailable = true;
        rankedChunks = [];
      } finally {
        endRetrieval();
      }
    }

    // ─── STEP 11: DISPATCH TO AGENT ──────────────────────────────────────────
    const registry = getAgentRegistry();
    let agentName = mapIntentToAgent(classification.intent, portalContext.portal_id);

    // Override to document_analysis_agent if file is present
    if (classification.has_file || uploadedFile) agentName = 'document_analysis';

    const agentFn = registry[agentName] || registry['general_health'];
    if (!agentFn) {
      throw new Error(`No agent found for: ${agentName}`);
    }

    const runAgent = () =>
      agentName === 'document_analysis'
        ? agentFn.run(query, rankedChunks, patientContext, classification, portalContext, uploadedFile)
        : agentFn.run(query, rankedChunks, patientContext, classification, portalContext);

    // ─── STEP 11–12: GENERATE, THEN SAFETY FILTER (Phase 11.7) ───────────────
    // The filter judges, never edits. A failing draft is generated once more with the broken
    // rules spelled out; if that still fails, a fixed refusal is delivered instead.
    const endGen = trace.span('generation');
    let rawResponse = await runAgent();
    let filtered = safetyCheck(rawResponse, classification, portalContext, retrievalConfidence);
    if (!filtered.passed) {
      portalContext.safety_constraints = constraintsFor(filtered.issues);
      rawResponse = await runAgent();
      filtered = safetyCheck(rawResponse, classification, portalContext, retrievalConfidence);
      delete portalContext.safety_constraints;
    }
    endGen();
    if (!filtered.passed) {
      await logAudit({ query, intent: 'safety_refusal', portalContext });
      return {
        response: refusalFor(portalContext.portal_id),
        urgency: classification.urgency === 'emergency' ? 'emergency' : 'normal',
        disclaimer: filtered.disclaimer,
        confidence: 0,
        sources: [],
        session_id: sessionId,
        blocked: true,
        block_reason: 'safety_filter',
        safety_issues: filtered.issues,
        trace: trace.finish({ ragUsed, generation: summariseGeneration() }),
      };
    }
    let answer = rawResponse;

    // ─── STEP 12b: GROUNDEDNESS / ATTRIBUTION (A9) ───────────────────────────
    // Verify the answer's claims are supported by the retrieved chunks. Poorly
    // grounded answers get a caveat and a downgraded confidence.
    let finalConfidence = classification.confidence;
    let groundednessCaveat = null;
    if (rankedChunks.length > 0) {
      const grounded = checkGroundedness(answer, rankedChunks);
      const applied = applyGroundedness(answer, finalConfidence, grounded);
      answer = applied.response;
      finalConfidence = applied.confidence;
      groundednessCaveat = applied.caveat;
      retrievalConfidence = grounded.verdict === 'ungrounded' ? 'low' : retrievalConfidence;
    }

    // ─── STEP 12c: OUTPUT GUARDRAILS — dosage safety (A10) ───────────────────
    const guarded = applyOutputGuardrails(answer);
    answer = guarded.response;
    if (groundednessCaveat) answer += `\n\n${groundednessCaveat}`;
    if (retrievalUnavailable) answer += `\n\n${RETRIEVAL_UNAVAILABLE}`;
    const notice = safetyCheck(answer, classification, portalContext, retrievalConfidence).notice;
    if (notice) answer = `${notice}\n\n${answer}`;

    // ─── STEP 13: PERSONA FORMATTING ─────────────────────────────────────────
    // Formatting is another model call: the formatted text is checked again, and if it broke a
    // rule the checked text is delivered as it was.
    const persona = policy.response_persona || 'patient_friendly';
    let formatted = await formatResponse(answer, persona, {
      detected_language: classification.detected_language,
    });
    if (!safetyCheck(formatted.text, classification, portalContext, retrievalConfidence).passed) formatted = { text: answer };

    // ─── STEP 14: STRUCTURED CITATIONS (Roadmap A9) ─────────────────────────
    // Verifiable citation objects (id, source, section, date) rather than a bare
    // source name — the doctor portal's "proper citations" requirement.
    const citations = buildCitations(rankedChunks);

    // ─── STEP 14b: AUDIT LOG (five-way versioning, Roadmap D) ────────────────
    await logAudit({
      query,
      response: formatted.text,
      intent: classification.intent,
      portalContext,
      blocked: false,
      safetyPassed: filtered.passed,
      confidence: classification.confidence,
      sources: rankedChunks.map(c => c.metadata?.source).filter(Boolean),
      retrievedChunkIds: rankedChunks.map(c => c.id),
      retrievalConfidence,
    });

    // ─── STEP 15: RETURN ─────────────────────────────────────────────────────
    const traceSummary = trace.finish({ ragUsed, generation: summariseGeneration() });
    const finalResult = {
      response: formatted.text,
      confidence: finalConfidence,
      sources: [...new Set(rankedChunks.map(c => c.metadata?.source_name || c.metadata?.source).filter(Boolean))],
      citations,
      retrieval_confidence: retrievalConfidence,
      disclaimer: filtered.disclaimer,
      urgency: classification.urgency,
      session_id: sessionId,
      blocked: false,
      trace: traceSummary,
    };

    // Caches (Phase 11.3): this actor only, and never an answer that is about someone.
    if (_cacheable(query, finalResult, { uploadedFile, patientContext, classification })) {
      _setCachedResponse(query, portalContext.user_id, portalContext.portal_id, finalResult);
      if (semCacheEligible && !filtered.blocked) {
        await semanticCache.set(query, portalContext.portal_id, finalResult, portalContext.user_id).catch((err) => console.warn('[orchestrator] semantic cache write failed:', err.code || err.name));
      }
    }

    return finalResult;

  } catch (err) {
    console.error('[orchestrator] Pipeline error:', err.message);

    // ─── DEGRADED MODE (D-2.2) ───────────────────────────────────────────────
    // Generation failed on every tier. If retrieval succeeded we still hold
    // ranked, audience-filtered, citable sources — and a clinical assistant that
    // hands back its sources is strictly more useful than one that returns
    // nothing. Answer with an extractive summary, clearly labelled, HTTP 200.
    //
    // Scope note: this covers GENERATION failure only. It must never be used to
    // paper over a failure of a safety control — a consent, policy or audit
    // failure still refuses the request.
    const generationFailed = err?.name === 'AllProvidersFailedError'
      || /All LLM providers failed/.test(err?.message || '');

    if (generationFailed && rankedChunks.length > 0) {
      // Degraded mode goes through the same output controls and audit as any answer (B-47):
      // the extracts are checked by the safety filter and the dosage guardrail; a failing
      // extract is not delivered.
      // Extracts that fail the safety filter are left out (quoted, never edited); if none is
      // left, nothing is delivered.
      const safeChunks = rankedChunks.filter(
        (c) => safetyCheck(String(c.text || c.content || ''), { intent: 'degraded' }, portalContext, retrievalConfidence).passed,
      );
      const extract = safeChunks.length ? applyOutputGuardrails(buildExtractiveSummary(safeChunks)).response : '';
      const checked = safeChunks.length
        ? safetyCheck(extract, { intent: 'degraded' }, portalContext, retrievalConfidence)
        : { passed: false, disclaimer: null };
      await logAudit({ query, intent: checked.passed ? 'degraded' : 'safety_refusal', portalContext });
      if (!checked.passed) {
        return {
          response: refusalFor(portalContext.portal_id),
          urgency: 'normal',
          disclaimer: checked.disclaimer,
          confidence: 0,
          sources: [],
          session_id: sessionId,
          blocked: true,
          block_reason: 'safety_filter',
          degraded: true,
          trace: trace.finish({ degraded: true, ragUsed, generation: summariseGeneration() }),
        };
      }
      const citations = buildCitations(safeChunks);
      return {
        response: extract,
        trace: trace.finish({ degraded: true, ragUsed, generation: summariseGeneration() }),
        urgency: 'normal',
        disclaimer: 'AI generation is unavailable; showing retrieved sources only. These extracts are unsummarised — verify against the cited source before acting.',
        confidence: 0.3,
        sources: [...new Set(safeChunks.map(c => c.metadata?.source_name || c.metadata?.source).filter(Boolean))],
        citations,
        retrieval_confidence: retrievalConfidence,
        session_id: sessionId,
        blocked: false,
        degraded: true,
        degraded_reason: 'llm_unavailable',
        provider_errors: err?.provider_errors || [],
      };
    }

    try { trace.finish({ error: true }); } catch (_) { /* trace best-effort */ }

    // Nothing retrieved either — there is genuinely nothing to serve.
    const portal = portalContext.portal_id;
    const errorMsg = ['doctor', 'hospital'].includes(portal)
      ? 'AI-Vaidya is temporarily unavailable. Please use standard clinical references for immediate needs.'
      : 'I\'m having a little trouble right now. Please try again in a moment, or contact your doctor directly for urgent queries.';

    return {
      response: errorMsg,
      urgency: 'normal',
      disclaimer: null,
      confidence: 0,
      sources: [],
      session_id: sessionId,
      error: true,
      degraded: generationFailed,
      degraded_reason: generationFailed ? 'llm_unavailable_no_sources' : 'pipeline_error',
      // Failed because the request ran out of time (no tier may start in the last 500 ms).
      timed_out: !!portalContext.deadline_at && Date.now() >= portalContext.deadline_at - 500,
    };
  }
}

/**
 * Collapse this request's generation calls into one trace summary. The answering
 * call is the deepest successful one; failures still contribute their errors so
 * a silent failover leaves evidence.
 */
function summariseGeneration() {
  const calls = getLlmTrace();
  if (calls.length === 0) return null;
  const answered = calls.filter(c => c.model_used).pop() || null;
  return {
    model_used: answered?.model_used ?? null,
    residency: answered?.residency ?? null,
    fallback_depth: answered?.fallback_depth ?? null,
    provider_errors: calls.flatMap(c => c.provider_errors || []),
  };
}

const RETRIEVAL_UNAVAILABLE =
  "Note: MediVault's medical knowledge base could not be searched just now, so this answer comes from general knowledge and has no cited sources.";

// ─── Citations & degraded rendering ──────────────────────────────────────────

function buildCitations(chunks) {
  return chunks.map(c => ({
    chunk_id: c.id,
    source: c.metadata?.source_name || c.metadata?.source || 'MediVault KB',
    section: Array.isArray(c.metadata?.heading_path) ? c.metadata.heading_path.join(' › ') : null,
    date: c.metadata?.effective_date || c.metadata?.ingested_at || null,
    audience: c.metadata?.audience || null,
  }));
}

/**
 * Extractive (NOT generative) summary for degraded mode. Deliberately verbatim:
 * when the model tier is down we must not synthesise clinical prose by some
 * other means. Quote the retrieved passages and attribute each one.
 */
const DEGRADED_MAX_SOURCES = 5;
const DEGRADED_EXTRACT_CHARS = 400;

function buildExtractiveSummary(chunks) {
  const lines = [
    '**AI generation is unavailable right now — showing the sources that matched your question.**',
    '',
    'These are verbatim extracts from MediVault\'s knowledge base, not a generated answer:',
    '',
  ];
  chunks.slice(0, DEGRADED_MAX_SOURCES).forEach((c, i) => {
    const name = c.metadata?.source_name || c.metadata?.source || 'MediVault KB';
    const section = Array.isArray(c.metadata?.heading_path) ? c.metadata.heading_path.join(' › ') : null;
    const body = String(c.text || c.content || '').replace(/\s+/g, ' ').trim().slice(0, DEGRADED_EXTRACT_CHARS);
    lines.push(`**${i + 1}. ${name}**${section ? ` — ${section}` : ''}`);
    lines.push(`> ${body}${body.length >= DEGRADED_EXTRACT_CHARS ? '…' : ''}`);
    lines.push('');
  });
  return lines.join('\n');
}

// ─── Audit logging ────────────────────────────────────────────────────────────
// The API writes the hash-chained ai_audit row for every request from what this request
// reports (api/query_handler.js); here we only note the intent the pipeline settled on.

async function logAudit({ intent, portalContext }) {
  portalContext.audit_intent = intent || 'unknown';
}

module.exports = { orchestrate };
