import type { PrismaService } from '../database/prisma.service.js';

/** Who did something on the platform: shown next to clinics, payments and cheques ("by Ali"). */
export interface Actor {
  id: string;
  username: string;
  fullName: string;
}

type Ids = (string | null | undefined)[];

/** Loads the names of the given users in one query. Unknown or missing ids give null. */
export async function loadActors(prisma: PrismaService, ids: Ids): Promise<(id: string | null | undefined) => Actor | null> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  const rows = wanted.length
    ? await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, username: true, fullName: true } })
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return (id) => (id ? (byId.get(id) ?? null) : null);
}
