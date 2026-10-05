// npm run keys:rotate — re-wraps everything sealed under an older key-encryption key
// (brief §3.6): file data keys (file_objects), TOTP secrets (mfa_factors) and invite
// tokens still waiting in the outbox. File contents are never re-encrypted: only the
// small wrapped keys change, so rotation is fast and the file chunks stay append-only.
//
// Procedure: put the new key in MV_KEK / MV_KEK_ID and the old one in MV_KEK_PREVIOUS /
// MV_KEK_PREVIOUS_ID, restart the API (it reads both), run this script, then remove the
// previous key. Safe to re-run: rows already under MV_KEK_ID are skipped.
// Owner connection (MIGRATION_DATABASE_URL) in the system context. Exit 0 = done,
// 1 = some rows could not be opened (listed by id), 2 = could not run.
import 'dotenv/config';
import { PrismaClient, Prisma } from '@prisma/client';
import { currentKekId, open, seal } from '../src/platform/crypto/secretbox.ts';
import { withSystemContext } from '../src/platform/db/system.ts';

const url = process.env.MIGRATION_DATABASE_URL;
if (!url || !process.env.MV_KEK) {
  console.error('keys:rotate needs MIGRATION_DATABASE_URL and the new MV_KEK / MV_KEK_ID.');
  process.exit(2);
}
const target = currentKekId();
const db = new PrismaClient({ datasourceUrl: url });
const BATCH = 200;
const failures: string[] = [];
const rewrap = (ciphertext: Uint8Array, context: string, keyId: string) =>
  new Uint8Array(seal(open(ciphertext, context, keyId), context).ciphertext);

async function files(): Promise<number> {
  let done = 0;
  for (;;) {
    const rows = await withSystemContext(db, 'keys.rotate', (tx) =>
      tx.fileObject.findMany({
        where: { kekId: { not: target }, id: { notIn: failures } },
        select: { id: true, publicId: true, dekCiphertext: true, kekId: true },
        take: BATCH,
      }),
    );
    if (!rows.length) return done;
    await withSystemContext(db, 'keys.rotate', async (tx) => {
      for (const r of rows) {
        try {
          const dek = rewrap(r.dekCiphertext, `file-dek:${r.publicId}`, r.kekId);
          // Compare-and-set on the old key id: a concurrent rotation cannot double-wrap.
          const { count } = await tx.fileObject.updateMany({
            where: { id: r.id, kekId: r.kekId },
            data: { dekCiphertext: dek, kekId: target },
          });
          done += count;
        } catch (err) {
          failures.push(r.id);
          console.error(`file_objects ${r.id}: ${(err as Error).message}`);
        }
      }
    });
  }
}

async function mfa(): Promise<number> {
  const rows = await withSystemContext(db, 'keys.rotate', (tx) =>
    tx.mfaFactor.findMany({
      where: { keyId: { not: target } },
      select: { id: true, userId: true, secretCiphertext: true, keyId: true },
    }),
  );
  let done = 0;
  await withSystemContext(db, 'keys.rotate', async (tx) => {
    for (const r of rows) {
      try {
        const secret = rewrap(r.secretCiphertext, `mfa-totp:${r.userId}`, r.keyId);
        done += (
          await tx.mfaFactor.updateMany({
            where: { id: r.id, keyId: r.keyId },
            data: { secretCiphertext: secret, keyId: target },
          })
        ).count;
      } catch (err) {
        failures.push(r.id);
        console.error(`mfa_factors ${r.id}: ${(err as Error).message}`);
      }
    }
  });
  return done;
}

async function invites(): Promise<number> {
  const rows = await withSystemContext(db, 'keys.rotate', (tx) =>
    tx.outboxEvent.findMany({
      where: { topic: 'invite.email', processedAt: null, NOT: { payload: { path: ['keyId'], equals: target } } },
      select: { id: true, payload: true },
    }),
  );
  let done = 0;
  await withSystemContext(db, 'keys.rotate', async (tx) => {
    for (const r of rows) {
      const p = r.payload as { sealedToken: string; keyId: string } & Record<string, unknown>;
      try {
        const sealedToken = Buffer.from(
          rewrap(Buffer.from(p.sealedToken, 'base64'), 'outbox:invite.email', p.keyId),
        ).toString('base64');
        await tx.outboxEvent.update({
          where: { id: r.id },
          data: { payload: { ...p, sealedToken, keyId: target } as Prisma.InputJsonValue },
        });
        done++;
      } catch (err) {
        failures.push(String(r.id));
        console.error(`outbox_events ${r.id}: ${(err as Error).message}`);
      }
    }
  });
  return done;
}

/** Live sessions' draft keys (Phase 8.6); revoked or expired sessions never need theirs again. */
async function draftKeys(): Promise<number> {
  const rows = await withSystemContext(db, 'keys.rotate', (tx) =>
    tx.authSession.findMany({
      where: { draftKeyId: { not: null }, NOT: { draftKeyId: target }, revokedAt: null, absoluteExpiresAt: { gt: new Date() } },
      select: { id: true, draftKeySealed: true, draftKeyId: true },
    }),
  );
  let done = 0;
  await withSystemContext(db, 'keys.rotate', async (tx) => {
    for (const r of rows) {
      try {
        const sealed = rewrap(r.draftKeySealed as Uint8Array, `draft-key:${r.id}`, r.draftKeyId as string);
        done += (
          await tx.authSession.updateMany({
            where: { id: r.id, draftKeyId: r.draftKeyId },
            data: { draftKeySealed: sealed, draftKeyId: target },
          })
        ).count;
      } catch (err) {
        failures.push(r.id);
        console.error(`auth_sessions ${r.id}: ${(err as Error).message}`);
      }
    }
  });
  return done;
}

try {
  console.log(`Re-wrapping under ${target}…`);
  console.log(`file data keys: ${await files()}`);
  console.log(`TOTP secrets: ${await mfa()}`);
  console.log(`queued invite tokens: ${await invites()}`);
  console.log(`session draft keys: ${await draftKeys()}`);
  if (failures.length) {
    console.error(
      `${failures.length} row(s) could not be opened with MV_KEK or MV_KEK_PREVIOUS — keep both keys and investigate.`,
    );
    process.exitCode = 1;
  } else {
    console.log('Done. Nothing references the previous key any more: MV_KEK_PREVIOUS can be removed.');
  }
} catch (err) {
  console.error(`keys:rotate failed: ${(err as Error).message}`);
  process.exitCode = 2;
} finally {
  await db.$disconnect();
}
