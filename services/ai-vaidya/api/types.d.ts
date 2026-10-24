// Shapes shared by the service's entry points (type-checked JS via // @ts-check).

/** Verified internal-token claims (the API signs them: backend/src/modules/ai/token.ts). */
export interface Claims {
  actorId: string;
  role: string;
  hospitalId: string | null;
  patientId: string | null;
  purpose: string | null;
  consentGrantId: string | null;
  basis: 'SELF' | 'CONSENT' | 'BREAK_GLASS' | 'NONE';
  requestId: string;
  bodyHash: string;
  iss: string;
  aud: string;
  iat: number;
  exp: number;
  jti: string;
}

/** The API's patient context (backend/src/modules/ai/context.ts). */
export interface PatientContextIn {
  patient_id: string;
  included?: string[];
  patient_age?: number | null;
  patient_gender?: string | null;
  allergy_status?: string | null;
  allergies?: string[];
  active_conditions?: string[];
  current_medications?: unknown[];
  vitals?: Record<string, unknown> | null;
  renal_function?: Record<string, unknown> | null;
  available_records?: string[];
}

export interface QueryBody {
  portal?: string;
  query?: string;
  conversationHistory?: Array<{ role?: string; content?: unknown }>;
  file?: { data: string; mimeType: string; name?: string } | null;
  sessionId?: string | null;
  patientContext?: PatientContextIn | null;
  /** Identifiers the API knows for this request; replaced before anything leaves the service. */
  identifiers?: Partial<
    Record<'patient' | 'people' | 'hospitals' | 'phones' | 'emails' | 'ids' | 'addresses', string[]>
  >;
}

export interface UploadedFile {
  data: string;
  filename: string;
  mimeType: string;
}

/** What the pipeline returns (only the fields this layer reads). */
export interface PipelineResult {
  response?: string;
  urgency?: string;
  cached?: boolean;
  blocked?: boolean;
  block_reason?: string;
  blocked_intent?: string;
  error?: boolean;
  degraded?: boolean;
  trace?: { model_used?: string | null; residency?: string | null } | null;
  disclaimer?: string | null;
  timed_out?: boolean;
  usage?: { inputTokens: number; outputTokens: number; costUsd: number | null };
  [key: string]: unknown;
}

export interface AuditMeta {
  decision: string;
  intent: string | null;
  providers: string[];
  /** Where the answering provider processes data (IN / NON_IN), null when none answered. */
  residency: string | null;
  /** SHA-256 of the de-identified prompt (what would be sent), never of the raw question. */
  promptHash: string;
  /** Model cost of this request in USD when every model it used is priced, else null. */
  costUsd: number | null;
  /** Tokens the providers reported for this request (AI-10). */
  inputTokens: number;
  outputTokens: number;
}
