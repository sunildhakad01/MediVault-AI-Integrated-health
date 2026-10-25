// AI-Vaidya through the API (brief Phase 11.1): the browser asks here; the API signs the user
// in, decides their tier from the role, resolves the patient scope and consent, builds the
// patient context under RLS, and only then asks the AI service with a 60-second signed token
// bound to the request body. Every request — answered, refused or failed — writes `ai_audit`
// before anything is returned (fail closed). No request transaction is held while the
// service thinks (`tx: false`): reads and audit writes run in their own short transactions.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AiDecision, PrismaClient } from '@prisma/client';
import prismaProxy from '../../config/prisma.js';
import { guardedRouter } from '../../platform/http/policy.ts';
import { route } from '../../platform/http/route.ts';
import { AppError, badRequest, forbidden, notFound } from '../../platform/http/errors.ts';
import { authorize, consentedPatientIds, resolveResource, type ActorContext } from '../../platform/authz/engine.ts';
import { recordAccess } from '../../platform/audit/access.ts';
import type { DbContext } from '../../platform/db/rls.ts';
import { CONTEXT_CATEGORIES, buildPatientContext, type ContextCategory } from './context.ts';
import { collectIdentifiers, type Identifiers } from './identifiers.ts';
import { bodyHash, signInternalToken, signingKey, type AiClaims } from './token.ts';
import { aiCostMicroInr, aiRequests, aiTokens } from '../../platform/metrics.ts';

export const aiRouter = guardedRouter('backend/src/modules/ai/routes.ts');

type ContextClient = PrismaClient & {
  $withContext<T>(ctx: DbContext, fn: (tx: PrismaClient) => Promise<T>, opts?: { timeoutMs?: number }): Promise<T>;
};
const db = (prismaProxy as unknown as { $unscoped: ContextClient }).$unscoped;

/** The portal tier each role answers in (§8.1 "AI-Vaidya tier"). */
const PORTAL: Partial<Record<ActorContext['role'], string>> = {
  patient: 'patient',
  doctor: 'doctor',
  // Interim (until the doctor-lite and drug-information tiers exist, Phase 11.9): the general
  // health tier, without any patient's context.
  nurse: 'patient',
  pharmacist: 'patient',
  hospital_admin: 'hospital',
  platform_admin: 'admin',
  super_admin: 'admin',
};

/** The whole request, including the service's own work, must finish in this time (§13.2). */
const DEADLINE_MS = 20_000;
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

const unavailable = () =>
  new AppError(503, 'AI_UNAVAILABLE', 'AI-Vaidya is unavailable right now. Please try again in a little while.');

interface Scope {
  patientId: string;
  basis: AiClaims['basis'];
  consentGrantId: string | null;
  purpose: string | null;
  context: DbContext;
}

interface AuditInput {
  actor: ActorContext;
  requestId: string;
  portal: string;
  scope: Scope | null;
  decision: AiDecision;
  intent?: string | null;
  providers?: string[];
  residency?: string | null;
  /** SHA-256 of the de-identified prompt, as the AI service reports it (null if it was never asked). */
  promptHash?: string | null;
  response?: string | null;
  costUsd?: number | null;
  /** Tokens the providers reported (null when the service never answered). */
  inputTokens?: number | null;
  outputTokens?: number | null;
  /** The patient a refused request named (scope is null when it was refused). */
  patientId?: string | null;
  startedAt: number;
}

const HEX64 = /^[0-9a-f]{64}$/;
/** Model cost in micro-rupees, when the trace priced it and AI_COST_USD_INR is configured. */
function costMicroInr(usd: number | null | undefined): bigint | null {
  const rate = Number(process.env.AI_COST_USD_INR);
  if (!usd || !(rate > 0)) return null;
  return BigInt(Math.round(usd * rate * 1_000_000));
}

const tokens = (v: number | null | undefined) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 2_147_483_647 ? v : null;

/**
 * Daily caps (Phase 11.12, AI-10): tokens per user and per hospital always, rupees too when
 * models are priced. Counted from ai_audit for today (IST), so they hold across API replicas.
 * Questions already in flight may finish past a cap; the next one is refused.
 */
async function overDailyCap(actor: ActorContext): Promise<AppError | null> {
  const rows = await db.$withContext(
    { userId: actor.userId, role: actor.role, hospitalId: actor.activeHospitalId },
    (tx) =>
      tx.$queryRaw<
        Array<{
          user_tokens: bigint;
          user_cost_micro_inr: bigint;
          hospital_tokens: bigint;
          hospital_cost_micro_inr: bigint;
        }>
      >`SELECT * FROM mv_ai_usage_today(${actor.userId}, ${actor.activeHospitalId})`,
  );
  const u = rows[0];
  if (!u) return null;
  const micro = (inr: number | undefined) => (inr && inr > 0 ? BigInt(Math.round(inr * 1_000_000)) : null);
  const userTokens = BigInt(Number(process.env.AI_DAILY_TOKENS_USER) || 200_000);
  const hospitalTokens = BigInt(Number(process.env.AI_DAILY_TOKENS_HOSPITAL) || 2_000_000);
  const userCost = micro(Number(process.env.AI_DAILY_COST_INR_USER));
  const hospitalCost = micro(Number(process.env.AI_DAILY_COST_INR_HOSPITAL));
  // The limit message still points to emergency help: a cap never stands between someone and 112.
  const SAFETY = ' If someone may be in danger, call 112 now.';
  if (u.user_tokens >= userTokens || (userCost !== null && u.user_cost_micro_inr >= userCost))
    return new AppError(
      429,
      'AI_DAILY_LIMIT',
      `You have reached today's AI-Vaidya limit. It resets at midnight (IST).${SAFETY}`,
    );
  if (
    actor.activeHospitalId &&
    (u.hospital_tokens >= hospitalTokens || (hospitalCost !== null && u.hospital_cost_micro_inr >= hospitalCost))
  )
    return new AppError(
      429,
      'AI_DAILY_LIMIT',
      `Your hospital has reached today's AI-Vaidya limit. It resets at midnight (IST).${SAFETY}`,
    );
  return null;
}

/** One `ai_audit` row; a failure here fails the request (nothing is delivered unaudited). */
async function writeAudit(a: AuditInput) {
  try {
    await db.$withContext({ userId: a.actor.userId, role: a.actor.role, hospitalId: a.actor.activeHospitalId }, (tx) =>
      tx.aiAudit.createMany({
        data: {
          requestId: a.requestId || null,
          actorUserId: a.actor.userId,
          actorRole: a.actor.role,
          hospitalId: a.actor.activeHospitalId,
          patientId: a.scope?.patientId ?? a.patientId?.slice(0, 64) ?? null,
          purpose: a.scope?.purpose ?? null,
          consentGrantId: a.scope?.consentGrantId ?? null,
          portal: a.portal,
          intent: a.intent?.slice(0, 60) ?? null,
          providers: (a.providers ?? []).map((p) => p.slice(0, 60)),
          residency: a.residency === 'IN' || a.residency === 'NON_IN' ? a.residency : null,
          promptHash: a.promptHash && HEX64.test(a.promptHash) ? a.promptHash : null,
          responseHash: a.response ? sha256(a.response) : null,
          decision: a.decision,
          latencyMs: Date.now() - a.startedAt,
          costMicroInr: costMicroInr(a.costUsd),
          inputTokens: tokens(a.inputTokens),
          outputTokens: tokens(a.outputTokens),
        },
      }),
    );
  } catch {
    throw unavailable();
  }
  // Metrics follow the audited row (Phase 12.2); the reason only for refusals, from a bounded set.
  aiRequests.inc({ decision: a.decision, reason: a.decision === 'REFUSED' ? (a.intent ?? '').slice(0, 40) : '' });
  const inTok = tokens(a.inputTokens);
  const outTok = tokens(a.outputTokens);
  if (inTok) aiTokens.inc({ kind: 'input' }, inTok);
  if (outTok) aiTokens.inc({ kind: 'output' }, outTok);
  const cost = costMicroInr(a.costUsd);
  if (cost) aiCostMicroInr.inc(Number(cost));
}

/** Asks the AI service as the API: signed token bound to this exact body. */
async function callService(path: string, claims: Omit<AiClaims, 'bodyHash'>, payload: unknown, method = 'POST') {
  const url = process.env.AI_SERVICE_URL;
  const seed = process.env.AI_SERVICE_SIGNING_KEY;
  if (!url || !seed) throw unavailable();
  const raw = method === 'GET' ? '' : JSON.stringify(payload);
  const token = signInternalToken({ ...claims, bodyHash: bodyHash(raw) }, signingKey(seed));
  let res: Response;
  try {
    res = await fetch(new URL(path, url), {
      method,
      headers: { authorization: `Bearer ${token}`, ...(raw && { 'content-type': 'application/json' }) },
      ...(raw && { body: raw }),
      signal: AbortSignal.timeout(DEADLINE_MS),
    });
  } catch (err) {
    if ((err as Error).name === 'TimeoutError')
      throw new AppError(504, 'AI_TIMEOUT', 'AI-Vaidya took too long to answer. Please try again.');
    throw unavailable();
  }
  if (!res.ok) throw unavailable();
  return (await res.json()) as Record<string, unknown>;
}

const claimsFor = (actor: ActorContext, requestId: string, scope: Scope | null): Omit<AiClaims, 'bodyHash'> => ({
  actorId: actor.userId,
  role: actor.role,
  hospitalId: actor.activeHospitalId,
  patientId: scope?.patientId ?? null,
  purpose: scope?.purpose ?? null,
  consentGrantId: scope?.consentGrantId ?? null,
  basis: scope?.basis ?? 'NONE',
  requestId,
});

/** The patient the question is about, authorised exactly like a clinical read. */
async function resolveScope(
  actor: ActorContext,
  requested: string | undefined,
  requestId: string,
  req: { ip?: string; get(h: string): string | undefined },
): Promise<Scope | null> {
  if (actor.role === 'patient') {
    if (requested && requested !== actor.patientId) throw notFound('Patient');
    if (!actor.patientId) return null;
    return {
      patientId: actor.patientId,
      basis: 'SELF',
      consentGrantId: null,
      purpose: null,
      context: { userId: actor.userId, role: actor.role, patientId: actor.patientId },
    };
  }
  if (!requested) return null;
  if (actor.role !== 'doctor') throw forbidden('AI_PATIENT_SCOPE', 'Only a treating doctor can ask about a patient');
  const resource = await resolveResource(db, 'patient', requested, actor);
  if (!resource) throw notFound('Patient');
  const d = await authorize(db, actor, 'ai.patient', resource);
  if (!d.allow) {
    await db.$withContext({ userId: actor.userId, role: actor.role, hospitalId: actor.activeHospitalId }, (tx) =>
      recordAccess(tx, {
        requestId,
        actor,
        patientId: requested,
        resourceType: 'ai_context',
        resourceId: null,
        action: 'DENIED',
        purpose: null,
        basis: d.basis,
        consentGrantId: null,
        breakGlassId: null,
        decision: 'DENY',
        denyReason: `${d.code}: ai.patient`,
        ip: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
      }),
    );
    throw new AppError(d.status, d.code, d.message);
  }
  return {
    patientId: requested,
    basis: d.basis === 'BREAK_GLASS' ? 'BREAK_GLASS' : 'CONSENT',
    consentGrantId: d.consentGrantId,
    purpose: d.purpose,
    context: d.context,
  };
}

/** Context sections this actor may see: all for the patient themself, else one consent per category. */
async function allowedCategories(actor: ActorContext, scope: Scope): Promise<Set<ContextCategory>> {
  if (scope.basis === 'SELF') return new Set(CONTEXT_CATEGORIES);
  const out = new Set<ContextCategory>();
  for (const c of CONTEXT_CATEGORIES)
    if ((await consentedPatientIds(db, actor, c, [scope.patientId])).has(scope.patientId)) out.add(c);
  return out;
}

const Turn = z.strictObject({
  role: z.enum(['user', 'assistant']),
  // Long assistant answers are cut, not refused: the history only steers the next answer.
  content: z
    .string()
    .max(20_000)
    .transform((s) => s.slice(0, 2_000)),
});

const QueryBody = z.strictObject({
  query: z.string().trim().max(2_000).default(''),
  patientId: z.string().min(1).max(64).optional(),
  conversationHistory: z.array(Turn).max(20).default([]),
  file: z
    .strictObject({
      data: z
        .string()
        .min(1)
        .max(10 * 1024 * 1024),
      mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']),
      name: z.string().trim().min(1).max(200),
    })
    .optional(),
  sessionId: z.string().max(80).optional(),
});

const Citation = z.object({
  source: z.string(),
  section: z.string().nullable().optional(),
  date: z.string().nullable().optional(),
});
const Answer = z.object({
  /** The answer with its disclaimer joined on (the service does this; Phase 11.12, AI-9). */
  response: z.string(),
  /** The answer alone: what a clinician may insert into a field from an AI draft. */
  draft: z.string(),
  urgency: z.string(),
  disclaimer: z.string().nullable(),
  confidence: z.number().nullable(),
  sources: z.array(z.string()),
  citations: z.array(Citation),
  sessionId: z.string().nullable(),
  blocked: z.boolean(),
  blockReason: z.string().nullable(),
  canAsk: z.array(z.string()),
  degraded: z.boolean(),
  /** The context sections the answer could draw on (empty without a patient). */
  contextIncluded: z.array(z.string()),
});

const DECISIONS = new Set<AiDecision>([
  'ANSWERED',
  'CACHE_HIT',
  'DEGRADED',
  'REFUSED',
  'BLOCKED_INJECTION',
  'BLOCKED_SAFETY',
  'CONSENT_DENIED',
  'EMERGENCY',
  'ERROR',
]);
const str = (v: unknown) => (typeof v === 'string' ? v : null);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

route(aiRouter, {
  method: 'POST',
  path: '/query',
  summary: 'Ask AI-Vaidya (tier from the role; a doctor may name a patient they hold consent for)',
  tags: ['ai'],
  action: 'ai.query',
  resource: 'none',
  rateLimit: 'ai',
  tx: false,
  body: QueryBody,
  status: 200,
  response: Answer,
  handler: async ({ actor, body, req, requestId }) => {
    const a = actor as ActorContext;
    const startedAt = Date.now();
    const portal = PORTAL[a.role];
    // Every request that reaches here is audited, refusals included (11.10).
    const refused = async (err: AppError) => {
      await writeAudit({
        actor: a,
        requestId,
        portal: portal ?? 'none',
        scope: null,
        patientId: body.patientId ?? null,
        decision: err.code === 'CONSENT_REQUIRED' ? 'CONSENT_DENIED' : 'REFUSED',
        intent: err.code.toLowerCase(),
        startedAt,
      });
      return err;
    };
    if (!portal) throw await refused(forbidden('AI_NOT_AVAILABLE', 'AI-Vaidya is not available for your role'));
    if (!body.query && !body.file) throw await refused(badRequest('Ask a question'));
    const capped = await overDailyCap(a);
    if (capped) throw await refused(capped);

    let scope: Scope | null = null;
    try {
      scope = await resolveScope(a, body.patientId, requestId, req);
    } catch (err) {
      if (err instanceof AppError) throw await refused(err);
      throw err;
    }

    let patientContext = null;
    let identifiers: Identifiers;
    if (scope) {
      const s = scope;
      const allowed = await allowedCategories(a, s);
      [patientContext, identifiers] = await db.$withContext(
        s.context,
        async (tx) => {
          const c = await buildPatientContext(tx, s.patientId, allowed);
          const ids = await collectIdentifiers(tx, a, s.patientId);
          await recordAccess(tx, {
            requestId,
            actor: a,
            patientId: s.patientId,
            resourceType: 'ai_context',
            resourceId: null,
            action: 'READ',
            purpose: (s.purpose as never) ?? null,
            basis: s.basis,
            consentGrantId: s.consentGrantId,
            breakGlassId: null,
            decision: 'ALLOW',
            resultCount: c.included.length,
            ip: req.ip ?? null,
            userAgent: req.get('user-agent') ?? null,
          });
          return [c, ids] as const;
        },
        { timeoutMs: 5_000 },
      );
    } else {
      identifiers = await db.$withContext(
        { userId: a.userId, role: a.role, hospitalId: a.activeHospitalId, patientId: a.patientId },
        (tx) => collectIdentifiers(tx, a, null),
        { timeoutMs: 5_000 },
      );
    }

    let out: Record<string, unknown>;
    try {
      out = await callService('/v1/query', claimsFor(a, requestId, scope), {
        portal,
        query: body.query,
        conversationHistory: body.conversationHistory,
        file: body.file ?? null,
        sessionId: body.sessionId ?? null,
        patientContext,
        identifiers,
      });
    } catch (err) {
      await writeAudit({ actor: a, requestId, portal, scope, decision: 'ERROR', startedAt });
      throw err;
    }

    const meta = (out.audit ?? {}) as Record<string, unknown>;
    const decision = DECISIONS.has(meta.decision as AiDecision) ? (meta.decision as AiDecision) : 'ERROR';
    const response = str(out.response) ?? '';
    await writeAudit({
      actor: a,
      requestId,
      portal,
      scope,
      decision,
      intent: str(meta.intent),
      providers: strings(meta.providers),
      residency: str(meta.residency),
      promptHash: str(meta.promptHash),
      costUsd: typeof meta.costUsd === 'number' ? meta.costUsd : null,
      inputTokens: typeof meta.inputTokens === 'number' ? meta.inputTokens : null,
      outputTokens: typeof meta.outputTokens === 'number' ? meta.outputTokens : null,
      response,
      startedAt,
    });
    return {
      response,
      draft: str(out.draft) ?? response,
      urgency: str(out.urgency) ?? 'normal',
      disclaimer: str(out.disclaimer),
      confidence: typeof out.confidence === 'number' ? out.confidence : null,
      sources: strings(out.sources),
      citations: (Array.isArray(out.citations) ? out.citations : [])
        .map((c) => Citation.safeParse(c))
        .flatMap((r) => (r.success ? [r.data] : [])),
      sessionId: str(out.session_id),
      blocked: out.blocked === true,
      blockReason: str(out.block_reason),
      canAsk: strings(out.can_ask),
      degraded: out.degraded === true,
      contextIncluded: patientContext?.included ?? [],
    };
  },
});

route(aiRouter, {
  method: 'POST',
  path: '/analytics',
  summary: 'An operational question answered from the aggregate AIKosh tables (no patient data)',
  tags: ['ai'],
  action: 'ai.analytics',
  resource: 'none',
  rateLimit: 'ai',
  tx: false,
  body: z.strictObject({ question: z.string().trim().min(3).max(500) }),
  status: 200,
  response: z.object({
    answer: z.string(),
    sql: z.string().nullable(),
    rows: z.array(z.record(z.string(), z.unknown())),
    /** Groups withheld because they describe fewer than 5 records. */
    suppressed: z.number().int().min(0),
  }),
  handler: async ({ actor, body, requestId }) => {
    const a = actor as ActorContext;
    const startedAt = Date.now();
    const portal = PORTAL[a.role] ?? 'admin';
    const capped = await overDailyCap(a);
    if (capped) {
      await writeAudit({
        actor: a,
        requestId,
        portal,
        scope: null,
        decision: 'REFUSED',
        intent: capped.code.toLowerCase(),
        startedAt,
      });
      throw capped;
    }
    let out: Record<string, unknown>;
    try {
      out = await callService('/v1/analytics', claimsFor(a, requestId, null), { question: body.question });
    } catch (err) {
      await writeAudit({
        actor: a,
        requestId,
        portal,
        scope: null,
        decision: 'ERROR',
        intent: 'analytics',
        startedAt,
      });
      throw err;
    }
    const answer = str(out.answer) ?? '';
    const meta = (out.audit ?? {}) as Record<string, unknown>;
    await writeAudit({
      actor: a,
      requestId,
      portal,
      scope: null,
      decision: out.error ? 'REFUSED' : 'ANSWERED',
      intent: 'analytics',
      providers: strings(meta.providers),
      promptHash: str(meta.promptHash),
      costUsd: typeof meta.costUsd === 'number' ? meta.costUsd : null,
      inputTokens: typeof meta.inputTokens === 'number' ? meta.inputTokens : null,
      outputTokens: typeof meta.outputTokens === 'number' ? meta.outputTokens : null,
      response: answer,
      startedAt,
    });
    return {
      answer,
      sql: str(out.sql),
      rows: (Array.isArray(out.rows) ? out.rows : []).filter(
        (r): r is Record<string, unknown> => !!r && typeof r === 'object' && !Array.isArray(r),
      ),
      suppressed: typeof out.suppressed === 'number' ? out.suppressed : 0,
    };
  },
});

route(aiRouter, {
  method: 'GET',
  path: '/stats',
  summary: "AI-Vaidya's rolling operational metrics (latency, cache, errors, cost; no patient data)",
  tags: ['ai'],
  action: 'ai.stats',
  resource: 'none',
  tx: false,
  response: z.record(z.string(), z.unknown()),
  handler: async ({ actor, requestId }) =>
    callService('/v1/stats', claimsFor(actor as ActorContext, requestId, null), null, 'GET'),
});
