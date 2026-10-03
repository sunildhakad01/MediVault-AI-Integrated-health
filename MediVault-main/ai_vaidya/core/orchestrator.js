// AI-Vaidya — orchestrator.js | MediVault Platform
// ==================================================
// Master routing logic: receives every query, runs the 15-step pipeline,
// returns a structured response object.

const { PORTAL_POLICIES, EMERGENCY_KEYWORDS } = require('../config/portal_policies');
const { classifyIntent, detectEmergency, mapIntentToAgent, checkIntentAllowed, blockReasonFor } = require('./intent_classifier');
const { buildContext } = require('./context_builder');
const { hybridRetrieve } = require('../rag/retriever');
const { rerank } = require('../rag/reranker');
const { check: safetyCheck } = require('./safety_filter');
const { format: formatResponse } = require('./response_formatter');
const { checkConsentCached } = require('../blockchain/consent_cache');
const { trimConversationHistory } = require('../utils/token_counter');
const { runWithLlmTrace, getLlmTrace } = require('./llm_client');
const { allowedAudiencesForPortal, RAG_VERSIONS } = require('../config/rag_config');
const semanticCache = require('../rag/semantic_cache');
const { correctiveRetrieve } = require('../rag/crag');
const { checkGroundedness, applyGroundedness } = require('./groundedness');
const { detectCrisis, applyOutputGuardrails } = require('./output_guardrails');
const { newTrace } = require('./telemetry');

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

function _responseCacheKey(query, patientId, portalId) {
  // Simple but effective hash — no crypto needed for a response cache key
  const raw = `${portalId}|${patientId || ''}|${query.trim().toLowerCase()}`;
  let hash = 0;
  for (let i = 0; i < raw.length; i++) {
    hash = (Math.imul(31, hash) + raw.charCodeAt(i)) | 0;
  }
  return `rc:${hash}`;
}

function _getCachedResponse(query, patientId, portalId) {
  const key = _responseCacheKey(query, patientId, portalId);
  const entry = _responseCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > RESPONSE_CACHE_TTL) {
    _responseCache.delete(key);
    return null;
  }
  return entry.result;
}

function _setCachedResponse(query, patientId, portalId, result) {
  // Evict oldest entry when at capacity
  if (_responseCache.size >= RESPONSE_CACHE_MAX) {
    const firstKey = _responseCache.keys().next().value;
    _responseCache.delete(firstKey);
  }
  const key = _responseCacheKey(query, patientId, portalId);
  _responseCache.set(key, { result, cachedAt: Date.now() });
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
 * @param {object} portalContext - { portal_id, user_id, patient_id, auth_token, user_name, ... }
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
  return runWithLlmTrace(() => _orchestrate(query, portalContext, conversationHistory, uploadedFile));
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

    // ─── STEP 3.5: RESPONSE CACHE CHECK ─────────────────────────────────────
    // Skip cache if file attached (file content changes the response)
    if (!uploadedFile && query) {
      const cached = _getCachedResponse(query, portalContext.patient_id, portalContext.portal_id);
      if (cached) {
        return { ...cached, session_id: sessionId, cached: true };
      }
    }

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

    // ─── STEP 6.5: SEMANTIC CACHE (general-knowledge, PHI-free only) ─────────
    // Only queries that need no patient records are eligible — the answer is
    // derived purely from the shared corpus, so it is safe to reuse across
    // sessions within the same portal-audience scope (Roadmap A11).
    const semCacheEligible = !uploadedFile && !classification.needs_patient_records;
    if (semCacheEligible) {
      const hit = await semanticCache.get(query, portalContext.portal_id).catch((err) => { console.warn('[orchestrator] semantic cache read failed:', err.code || err.name); return null; });
      if (hit) {
        trace.finish({ cached: true });
        return { ...hit.result, session_id: sessionId, cached: true, cache_kind: hit.via };
      }
    }

    // ─── STEP 7: CONSENT CHECK ───────────────────────────────────────────────
    if (policy.requires_consent_check && portalContext.patient_id && portalContext.user_id && portalContext.patient_id !== portalContext.user_id) {
      const consentResult = await checkConsentCached(portalContext.patient_id, portalContext.user_id, portalContext.auth_token);
      const hasConsent = consentResult?.allowed === true;
      if (!hasConsent) {
        const blocked = buildConsentRequiredResponse(portalContext);
        return { ...blocked, session_id: sessionId };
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
      try {
        patientContext = await buildContext(portalContext, classification.entities);
      } catch (err) {
        if (err.message === 'AUTH_EXPIRED') {
          return { response: 'Your session has expired. Please log in again.', urgency: 'normal', session_id: sessionId };
        }
        // Non-fatal — continue without patient context
      }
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
          patient_id: policy.data_scope === 'own_records_only'
            ? (portalContext.patient_id || portalContext.user_id)
            : undefined,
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
      } catch (_) {
        // RAG failure is non-fatal — LLM answers from parametric knowledge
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

    const endGen = trace.span('generation');
    let rawResponse;
    if (agentName === 'document_analysis') {
      rawResponse = await agentFn.run(query, rankedChunks, patientContext, classification, portalContext, uploadedFile);
    } else {
      rawResponse = await agentFn.run(query, rankedChunks, patientContext, classification, portalContext);
    }
    endGen();

    // ─── STEP 12: SAFETY FILTER ───────────────────────────────────────────────
    const filtered = safetyCheck(rawResponse, classification, portalContext, retrievalConfidence);

    // ─── STEP 12b: GROUNDEDNESS / ATTRIBUTION (A9) ───────────────────────────
    // Verify the answer's claims are supported by the retrieved chunks. Poorly
    // grounded answers get a caveat and a downgraded confidence.
    let finalConfidence = classification.confidence;
    let groundednessCaveat = null;
    if (rankedChunks.length > 0) {
      const grounded = checkGroundedness(filtered.response, rankedChunks);
      const applied = applyGroundedness(filtered.response, finalConfidence, grounded);
      filtered.response = applied.response;
      finalConfidence = applied.confidence;
      groundednessCaveat = applied.caveat;
      retrievalConfidence = grounded.verdict === 'ungrounded' ? 'low' : retrievalConfidence;
    }

    // ─── STEP 12c: OUTPUT GUARDRAILS — dosage safety (A10) ───────────────────
    const guarded = applyOutputGuardrails(filtered.response);
    filtered.response = guarded.response;
    if (groundednessCaveat) filtered.response += `\n\n${groundednessCaveat}`;

    // ─── STEP 13: PERSONA FORMATTING ─────────────────────────────────────────
    const persona = policy.response_persona || 'patient_friendly';
    const formatted = await formatResponse(filtered.response, persona, {
      detected_language: classification.detected_language,
    });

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

    // Per-(portal,patient) exact response cache (in-process, short TTL).
    if (!uploadedFile && classification.urgency !== 'emergency') {
      _setCachedResponse(query, portalContext.patient_id, portalContext.portal_id, finalResult);
    }

    // Cross-session semantic cache — ONLY for PHI-free general-knowledge answers
    // (needs_patient_records === false), scoped by portal audience (Roadmap A11).
    if (semCacheEligible && !filtered.blocked && classification.urgency !== 'emergency') {
      await semanticCache.set(query, portalContext.portal_id, finalResult).catch((err) => console.warn('[orchestrator] semantic cache write failed:', err.code || err.name));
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
      try { trace.finish({ degraded: true, ragUsed, generation: summariseGeneration() }); } catch (_) { /* best-effort */ }
      const citations = buildCitations(rankedChunks);
      return {
        response: buildExtractiveSummary(rankedChunks),
        urgency: 'normal',
        disclaimer: 'AI generation is unavailable; showing retrieved sources only. These extracts are unsummarised — verify against the cited source before acting.',
        confidence: 0.3,
        sources: [...new Set(rankedChunks.map(c => c.metadata?.source_name || c.metadata?.source).filter(Boolean))],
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
    fallback_depth: answered?.fallback_depth ?? null,
    provider_errors: calls.flatMap(c => c.provider_errors || []),
  };
}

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

async function logAudit({ query, response, intent, portalContext, blocked, safetyPassed, confidence, sources, retrievedChunkIds, retrievalConfidence }) {
  if (process.env.AIVAIDYA_AUDIT_LOGGING !== 'true') return;

  try {
    const crypto = require('crypto');
    const entry = {
      query_id: crypto.randomUUID(),
      session_id: portalContext.session_id,
      portal_id: portalContext.portal_id,
      user_id: portalContext.user_id,
      user_role: portalContext.portal_id,
      patient_id: portalContext.patient_id || null,
      query_text: query,
      intent: intent || 'unknown',
      agent_used: intent || 'unknown',
      model_version: process.env.AIVAIDYA_PRIMARY_MODEL || 'gemini-2.0-flash',
      // Five-way versioning (Roadmap D) — makes any answer reproducible.
      corpus_version: RAG_VERSIONS.corpusVersion,
      index_version: RAG_VERSIONS.indexVersion,
      embedding_model_version: RAG_VERSIONS.embeddingModel,
      prompt_template_version: process.env.AIVAIDYA_PROMPT_VERSION || 'v1',
      retrieved_sources: sources || [],
      retrieved_chunk_ids: retrievedChunkIds || [],
      retrieval_confidence: retrievalConfidence || 'n/a',
      response_hash: crypto.createHash('sha256').update(response || '').digest('hex'),
      confidence: confidence || 0,
      urgency: 'normal',
      safety_passed: safetyPassed !== false,
      blocked: Boolean(blocked),
      timestamp: new Date().toISOString(),
    };

    // Write to audit_logger if available
    try {
      const auditLogger = require('../blockchain/audit_logger');
      await auditLogger.log(entry);
    } catch (_) {
      // Audit logger not yet implemented — silent fail
    }
  } catch (_) { /* non-fatal */ }
}

module.exports = { orchestrate };
