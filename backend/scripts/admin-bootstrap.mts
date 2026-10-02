// npm run admin:bootstrap — creates the first super_admin interactively (brief
// Phase 3). Requires TOTP enrolment before the account exists. Refuses when a
// super_admin already exists unless --force-additional is given, which first
// re-authenticates an existing super_admin (password + TOTP).
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { randomInt } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { hashSecret, passwordProblem, verifySecret } from '../src/platform/auth/credentials.ts';
import { beginTotpEnrolment, hasConfirmedTotp, issueRecoveryCodes, verifyTotp } from '../src/platform/auth/mfa.ts';

const db = new PrismaClient();
const rl = createInterface({ input: stdin, output: stdout, terminal: true });

/** Reads a line without echoing it (passwords, codes). */
async function secret(prompt: string): Promise<string> {
  const out = rl as unknown as { _writeToOutput?: (s: string) => void; output: NodeJS.WriteStream };
  const original = out._writeToOutput;
  stdout.write(prompt);
  out._writeToOutput = () => undefined;
  try {
    return (await rl.question('')).trim();
  } finally {
    out._writeToOutput = original;
    stdout.write('\n');
  }
}

async function confirmExistingSuperAdmin(): Promise<string> {
  console.log('A super_admin already exists. Authenticate as an existing super_admin to add another.');
  const email = (await rl.question('Existing super_admin email: ')).trim().toLowerCase();
  const user = await db.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, role: 'super_admin', isActive: true } });
  const ok = await verifySecret(await secret('Password: '), user?.passwordHash);
  if (!user || !ok.ok || !(await hasConfirmedTotp(db, user.userId))) throw new Error('Authentication failed');
  if (!(await verifyTotp(db, user.userId, await secret('Authenticator code: ')))) throw new Error('Authentication failed');
  return user.userId;
}

async function main() {
  const force = process.argv.includes('--force-additional');
  const existing = await db.user.count({ where: { role: 'super_admin', isActive: true, deletedAt: null } });
  let approvedBy: string | null = null;
  if (existing > 0) {
    if (!force) throw new Error('A super_admin already exists. Use --force-additional (requires an existing super_admin to authenticate).');
    approvedBy = await confirmExistingSuperAdmin();
  }

  const email = (await rl.question('New super_admin email: ')).trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Invalid email');
  if (await db.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } })) throw new Error('An account with this email already exists');
  const firstName = (await rl.question('First name: ')).trim().slice(0, 100) || null;
  const lastName = (await rl.question('Last name: ')).trim().slice(0, 100) || null;

  let password = '';
  for (;;) {
    password = await secret('Password (min 10 characters): ');
    const problem = passwordProblem(password, email);
    if (problem) {
      console.log(problem);
      continue;
    }
    if ((await secret('Repeat password: ')) === password) break;
    console.log('Passwords do not match.');
  }
  const passwordHash = await hashSecret(password);

  // Everything happens in one transaction: if TOTP enrolment is not completed
  // the account is never created.
  const recoveryCodes = await db.$transaction(
    async (tx) => {
      const txDb = tx as unknown as PrismaClient;
      const user = await tx.user.create({
        data: {
          userId: `MV-IND-${randomInt(0, 0xffffff).toString(16).toUpperCase().padStart(6, '0')}`,
          role: 'super_admin',
          email,
          isEmailVerified: true,
          passwordHash,
          passwordChangedAt: new Date(),
          firstName,
          lastName,
        },
      });
      const enrolment = await beginTotpEnrolment(txDb, user.userId, email);
      console.log('\nAdd this account to your authenticator app:');
      console.log(`  otpauth URI : ${enrolment.otpauthUri}`);
      console.log(`  secret      : ${enrolment.secret}\n`);
      for (let attempt = 1; ; attempt++) {
        if (await verifyTotp(txDb, user.userId, await secret('Code from the app: '), true)) break;
        if (attempt >= 5) throw new Error('TOTP enrolment failed; nothing was created');
        console.log('That code is not valid — check the time on the device and try again.');
      }
      await tx.adminAuditLog.create({
        data: { adminId: approvedBy ?? user.userId, action: 'super_admin_bootstrapped', targetType: 'user', targetId: user.userId, metadata: { forceAdditional: force } },
      });
      return issueRecoveryCodes(txDb, user.userId);
    },
    { timeout: 15 * 60_000, maxWait: 10_000 },
  );

  console.log('\nsuper_admin created. Recovery codes (each works once — store them offline now; they are not shown again):');
  for (const code of recoveryCodes) console.log(`  ${code}`);
}

main()
  .catch((err: Error) => {
    console.error(`admin:bootstrap: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    rl.close();
    await db.$disconnect();
  });
