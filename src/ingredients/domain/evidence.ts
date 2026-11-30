import type { Diet } from '../../preferences/domain/preferences.js';

/** Clase de dieta de un alimento: la alimentación más restrictiva que lo acepta. */
const ORDER: readonly Diet[] = [
  'VEGAN',
  'VEGETARIAN',
  'PESCATARIAN',
  'OMNIVORE',
];
const rank = (diet: Diet) => ORDER.indexOf(diet);

/** Una alimentación acepta la clase si es igual o más permisiva. Sin clase no hay evidencia. */
export function dietAccepts(diet: Diet, dietClass: Diet | null): boolean {
  return dietClass !== null && rank(diet) >= rank(dietClass);
}
export function stricterDiet(a: Diet | null, b: Diet | null): Diet | null {
  if (a === null || b === null) return null;
  return rank(a) >= rank(b) ? a : b;
}

export interface EvidenceNode {
  id: string;
  /** Cobertura revisada: alérgenos propios, clase de dieta y componentes completos. */
  reviewed: boolean;
  dietClass: Diet | null;
  allergens: string[];
  components: string[];
}
export type GapKind = 'UNKNOWN' | 'UNREVIEWED' | 'CYCLE';
export interface Gap {
  kind: GapKind;
  ingredientIds: string[];
}
export interface Evidence {
  /** Unión de alérgenos declarados en todo el grafo, incluso en nodos sin revisar. */
  allergens: string[];
  /** Clase combinada. null si algún nodo carece de clase o el grafo está incompleto. */
  dietClass: Diet | null;
  /** Sólo una evidencia completa permite afirmar ausencia de alérgenos o aptitud de dieta. */
  complete: boolean;
  gaps: Gap[];
}

/**
 * Recorre la composición completa de los alimentos indicados. Un ID ausente, un nodo sin
 * revisar o un ciclo vuelven incompleta la evidencia: nunca se interpreta como ausencia.
 */
export function resolveEvidence(
  rootIds: string[],
  nodes: ReadonlyMap<string, EvidenceNode>,
): Evidence {
  const allergens = new Set<string>();
  const unknown = new Set<string>();
  const unreviewed = new Set<string>();
  const cycles = new Set<string>();
  let dietClass: Diet | null = 'VEGAN';
  const done = new Set<string>();
  const visit = (id: string, path: string[]) => {
    if (path.includes(id)) {
      const cycle = path.slice(path.indexOf(id)).sort();
      cycles.add(JSON.stringify(cycle));
      return;
    }
    if (done.has(id)) return;
    const node = nodes.get(id);
    if (!node) {
      unknown.add(id);
      done.add(id);
      return;
    }
    for (const a of node.allergens) allergens.add(a);
    if (!node.reviewed) unreviewed.add(id);
    dietClass = stricterDiet(dietClass, node.dietClass);
    for (const child of node.components) visit(child, [...path, id]);
    done.add(id);
  };
  for (const id of rootIds) visit(id, []);
  const gaps: Gap[] = [];
  if (unknown.size)
    gaps.push({ kind: 'UNKNOWN', ingredientIds: [...unknown].sort() });
  if (unreviewed.size)
    gaps.push({ kind: 'UNREVIEWED', ingredientIds: [...unreviewed].sort() });
  for (const cycle of [...cycles].sort())
    gaps.push({ kind: 'CYCLE', ingredientIds: JSON.parse(cycle) as string[] });
  const complete = gaps.length === 0;
  return {
    allergens: [...allergens].sort(),
    dietClass: complete ? dietClass : null,
    complete,
    gaps,
  };
}

/**
 * Devuelve el ciclo que produciría asignar `components` a `parent`, o null.
 * `edges` es el grafo vigente; la arista nueva reemplaza las del padre.
 */
export function findCycle(
  edges: ReadonlyMap<string, readonly string[]>,
  parent: string,
  components: readonly string[],
): string[] | null {
  const childrenOf = (id: string) =>
    id === parent ? components : (edges.get(id) ?? []);
  const seen = new Set<string>();
  const search = (id: string, path: string[]): string[] | null => {
    for (const child of childrenOf(id)) {
      if (child === parent) return [...path, child];
      if (seen.has(child)) continue;
      seen.add(child);
      const found = search(child, [...path, child]);
      if (found) return found;
    }
    return null;
  };
  return search(parent, [parent]);
}

/** IDs alcanzables desde las raíces (incluidas), sin repetir y tolerando ciclos. */
export function reachableIds(
  rootIds: string[],
  nodes: ReadonlyMap<string, EvidenceNode>,
): string[] {
  const seen = new Set<string>();
  const stack = [...rootIds];
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(nodes.get(id)?.components ?? []));
  }
  return [...seen].sort();
}
