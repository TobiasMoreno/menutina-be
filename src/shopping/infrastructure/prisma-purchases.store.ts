import type { Db, Tx } from '../../db/prisma.js';
import { Rational } from '../../shared/rational.js';
import { keyOf } from '../domain/projection.js';
import type {
  PurchaseEntry,
  PurchaseStore,
} from '../application/shopping.service.js';

export class PrismaPurchaseStore implements PurchaseStore {
  constructor(private readonly db: Db) {}

  async purchases(planId: string, client: Db | Tx = this.db) {
    const rows = await client.purchasedQuantity.findMany({
      where: { planId },
    });
    return new Map(
      rows.map((r) => [keyOf(r), Rational.parse(r.purchased.toFixed())]),
    );
  }

  async setPurchases(
    userId: string,
    planId: string,
    planRevision: number,
    restrictionsRevision: number,
    prepare: (purchases: Map<string, Rational>) => PurchaseEntry[],
  ) {
    return this.db.$transaction(async (tx) => {
      // Bloquea el plan: una activación o archivo concurrente espera o invalida.
      const plan = await tx.$queryRaw<
        { status: string; revision: number; restrictions_revision: number }[]
      >`
        SELECT p.status::text, p.revision, u.restrictions_revision FROM app.meal_plans p
        JOIN app.user_preferences u ON u.user_id = p.user_id
        WHERE p.id = ${planId}::uuid AND p.user_id = ${userId}::uuid
        FOR UPDATE OF p FOR SHARE OF u`;
      if (plan[0]?.status !== 'ACTIVE') return 'NOT_ACTIVE' as const;
      if (
        plan[0].revision !== planRevision ||
        plan[0].restrictions_revision !== restrictionsRevision
      )
        return 'CONFLICT' as const;
      const entries = prepare(await this.purchases(planId, tx));
      for (const e of entries) {
        const id = {
          planId,
          week: e.week,
          month: e.month,
          ingredientId: e.ingredientId,
          unit: e.unit,
          state: e.state,
        };
        if (!e.purchased.isPositive())
          await tx.purchasedQuantity.deleteMany({ where: id });
        else
          await tx.purchasedQuantity.upsert({
            where: { planId_week_month_ingredientId_unit_state: id },
            create: { ...id, purchased: e.purchased.toDecimal(6) },
            update: { purchased: e.purchased.toDecimal(6) },
          });
      }
      return 'OK' as const;
    });
  }

  async categoryLabels() {
    const rows = await this.db.shoppingCategory.findMany();
    return new Map(rows.map((r) => [r.code, r.label]));
  }
}
