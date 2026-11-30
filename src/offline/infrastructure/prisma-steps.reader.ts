import type { Db } from '../../db/prisma.js';
import type { StepsReader } from '../application/offline.service.js';

export class PrismaStepsReader implements StepsReader {
  constructor(private readonly db: Db) {}
  async steps(versionIds: string[]) {
    if (versionIds.length === 0) return new Map<string, string[]>();
    const rows = await this.db.recipeVersion.findMany({
      where: { id: { in: versionIds } },
      select: { id: true, steps: true },
    });
    return new Map(rows.map((r) => [r.id, r.steps]));
  }
}
