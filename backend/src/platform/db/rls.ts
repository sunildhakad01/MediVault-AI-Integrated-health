// Row-level-security context (brief §3.4, §6 Phase 2.4).
// Every request that touches tenant data runs inside ONE transaction whose first
// statement sets the RLS settings with set_config(..., is_local => true). They
// vanish at COMMIT/ROLLBACK, so a pooled connection can never carry one
// request's tenant into another's.
import { Prisma } from '@prisma/client';

export interface DbContext {
  /** Actor's active hospital (tenant). */
  hospitalId?: string | null;
  /** The actor's own patient id (patients only). */
  patientId?: string | null;
  /** A patient the policy engine authorised for this request (consent / break-glass). */
  authorizedPatientId?: string | null;
  userId?: string | null;
  role?: string | null;
}

type TxClient = Prisma.TransactionClient;

const SETTINGS: ReadonlyArray<[keyof DbContext, string]> = [
  ['hospitalId', 'app.hospital_id'],
  ['patientId', 'app.patient_id'],
  ['authorizedPatientId', 'app.authorized_patient_id'],
  ['userId', 'app.user_id'],
  ['role', 'app.role'],
];

/** Applies the context to the current transaction. Exported for the system module only. */
export async function applyContext(tx: TxClient, ctx: DbContext, bypass = false): Promise<void> {
  const values = SETTINGS.map(([key]) => (ctx[key] == null ? '' : String(ctx[key])));
  await tx.$executeRaw`
    SELECT set_config('app.hospital_id', ${values[0]}, true),
           set_config('app.patient_id', ${values[1]}, true),
           set_config('app.authorized_patient_id', ${values[2]}, true),
           set_config('app.user_id', ${values[3]}, true),
           set_config('app.role', ${values[4]}, true),
           set_config('app.bypass', ${bypass ? 'on' : ''}, true)`;
}

export interface ContextOptions {
  timeoutMs?: number;
  isolationLevel?: Prisma.TransactionIsolationLevel;
}

/**
 * Adds `$withContext(ctx, fn)` to a Prisma client: runs `fn(tx)` in a transaction
 * that sees only the rows the RLS policies allow for `ctx`.
 */
export const rlsExtension = Prisma.defineExtension((client) =>
  client.$extends({
    name: 'rls-context',
    client: {
      $withContext<T>(ctx: DbContext, fn: (tx: TxClient) => Promise<T>, opts: ContextOptions = {}): Promise<T> {
        const base = Prisma.getExtensionContext(this) as unknown as {
          $transaction: (fn: (tx: TxClient) => Promise<T>, o?: object) => Promise<T>;
        };
        return base.$transaction(
          async (tx) => {
            await applyContext(tx, ctx);
            return fn(tx);
          },
          {
            timeout: opts.timeoutMs ?? 10_000,
            // A request holds one pooled connection for its lifetime: wait for one rather than fail fast.
            maxWait: 10_000,
            ...(opts.isolationLevel && { isolationLevel: opts.isolationLevel }),
          },
        );
      },
    },
  }),
);
