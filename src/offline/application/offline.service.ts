import type { PlansService } from '../../planning/application/plans.service.js';
import type { CandidateReader } from '../../planning/application/ports.js';
import type { ShoppingService } from '../../shopping/application/shopping.service.js';

/** Pasos de las versiones planificadas: lo único que la lectura de candidatas no trae. */
export interface StepsReader {
  steps(versionIds: string[]): Promise<Map<string, string[]>>;
}

/**
 * Proyección mínima del menú activo para leer sin conexión (F8.2): turnos, lista de
 * compras completa y las recetas que usa. Sin preferencias, alergias ni metas.
 */
export class OfflineService {
  constructor(
    private readonly plans: PlansService,
    private readonly shopping: ShoppingService,
    private readonly reader: CandidateReader,
    private readonly steps: StepsReader,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async snapshot(userId: string) {
    const downloadedAt = this.clock();
    const plan = await this.plans.active(userId);
    const shopping = await this.shopping.list(userId, plan.id, {
      period: 'plan',
      show: 'all',
    });
    const ids = [
      ...new Set(
        plan.items.flatMap((i) =>
          i.status === 'PLANNED' && i.versionId ? [i.versionId] : [],
        ),
      ),
    ];
    const [versions, steps] = await Promise.all([
      this.reader.versionsById(userId, ids),
      this.steps.steps(ids),
    ]);
    return {
      downloadedAt,
      plan,
      shopping,
      recipes: versions
        .map((v) => ({ ...v, steps: steps.get(v.versionId) ?? [] }))
        .sort((a, b) => a.title.localeCompare(b.title, 'es')),
    };
  }
}
