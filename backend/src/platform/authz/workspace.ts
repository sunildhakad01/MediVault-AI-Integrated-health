// Specialty → workspace (brief §7.0.1). The controlled map (`specialty_workspace_map`, seeded with
// the brief's rules, edited by platform administrators) is authoritative; a specialty that is not
// in it fails closed to GENERAL and is listed for the platform administrators.
import type { Prisma, PrismaClient, Workspace } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

export const specialtyKey = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

export async function resolveWorkspace(
  db: Db,
  specialization: string | null | undefined,
): Promise<{ workspace: Workspace; mapped: boolean }> {
  const key = specialtyKey(specialization);
  if (!key) return { workspace: 'GENERAL', mapped: false };
  const row = await db.specialtyWorkspaceMap.findUnique({ where: { specialtyKey: key }, select: { workspace: true } });
  return row ? { workspace: row.workspace, mapped: true } : { workspace: 'GENERAL', mapped: false };
}
