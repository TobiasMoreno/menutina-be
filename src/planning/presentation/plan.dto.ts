import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { PRESETS, type Preset } from '../../preferences/domain/preferences.js';
import {
  EXCLUSION_REASONS,
  type ExclusionReason,
} from '../domain/eligibility.js';
import { PLAN_DAYS } from '../domain/generator.js';
import { ITEM_STATUSES, type ItemStatus } from '../domain/editing.js';
import type { PlanSummary } from '../application/ports.js';
import type { PlanItemView, PlanView } from '../application/plans.service.js';

const SLOTS = ['LUNCH', 'DINNER'] as const;
const PLAN_STATUSES = ['PROPOSED', 'ACTIVE', 'ARCHIVED'] as const;
const UNFILLED = [
  'NO_ELIGIBLE_RECIPES',
  'REPEAT_INTERVAL',
  'INCOMPATIBLE',
] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class CreatePlanDto {
  @ApiProperty({ type: String, format: 'date', example: '2027-03-01' })
  @Matches(DATE)
  startDate!: string;
  @ApiProperty({ type: Number, enum: PLAN_DAYS })
  @IsIn(PLAN_DAYS)
  days!: (typeof PLAN_DAYS)[number];
  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 12,
    description: 'Porciones por comida. Por defecto, las personas del hogar.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  people?: number;
  @ApiProperty({
    type: Number,
    minimum: 1,
    description: 'Revisión de preferencias vista. 409 si cambió.',
  })
  @IsInt()
  @Min(1)
  preferencesRevision!: number;
  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: 2147483647,
    description:
      'Semilla de desempate. Por defecto se deriva de la clave de idempotencia.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2147483647)
  seed?: number;
}
export class DuplicatePlanDto {
  @ApiProperty({ type: String, format: 'date' })
  @Matches(DATE)
  startDate!: string;
  @ApiProperty({ type: Number, minimum: 1 })
  @IsInt()
  @Min(1)
  preferencesRevision!: number;
}
export class ActivatePlanDto {
  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Plan activo que la persona vio y acepta reemplazar; null si no tenía. 409 ACTIVE_PLAN_CHANGED si no coincide.',
  })
  @ValidateIf((o: ActivatePlanDto) => o.expectedActivePlanId !== null)
  @IsUUID()
  expectedActivePlanId!: string | null;
  @ApiProperty({
    type: Boolean,
    description: 'Confirma activar con turnos sin asignar.',
  })
  @IsBoolean()
  confirmPartial!: boolean;
}
export class PatchItemDto {
  @ApiProperty({ type: Number, minimum: 1 })
  @IsInt()
  @Min(1)
  expectedRevision!: number;
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 12 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  servings?: number;
  @ApiPropertyOptional({
    enum: ['PLANNED', 'REMOVED', 'AWAY'],
    description:
      'REMOVED: eliminar. AWAY: comer fuera de casa. PLANNED: restaurar la receta del turno.',
  })
  @IsOptional()
  @IsIn(['PLANNED', 'REMOVED', 'AWAY'])
  status?: 'PLANNED' | 'REMOVED' | 'AWAY';
  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Versión elegida: debe ser accesible y compatible.',
  })
  @IsOptional()
  @IsUUID()
  recipeVersionId?: string;
}
export class SwapItemsDto {
  @ApiProperty({ type: Number, minimum: 1 })
  @IsInt()
  @Min(1)
  expectedRevision!: number;
  @ApiProperty({ type: [String], minItems: 2, maxItems: 2 })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsUUID('all', { each: true })
  itemIds!: [string, string];
}
export class ListPlansQueryDto {
  @ApiPropertyOptional({ enum: PLAN_STATUSES, enumName: 'MealPlanStatus' })
  @IsOptional()
  @IsIn(PLAN_STATUSES)
  status?: (typeof PLAN_STATUSES)[number];
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
  @ApiPropertyOptional({ type: String, maxLength: 400 })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  cursor?: string;
}

class PlanWeightsDto {
  @ApiProperty({ type: Number }) taste!: number;
  @ApiProperty({ type: Number }) nutrition!: number;
  @ApiProperty({ type: Number }) shopping!: number;
}
class NutrientValuesDto {
  @ApiProperty({ type: String, nullable: true }) KCAL!: string | null;
  @ApiProperty({ type: String, nullable: true }) PROTEIN!: string | null;
  @ApiProperty({ type: String, nullable: true }) CARBS!: string | null;
  @ApiProperty({ type: String, nullable: true }) FAT!: string | null;
}
class DeviationsDto {
  @ApiPropertyOptional({ type: String, nullable: true }) KCAL?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  PROTEIN?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) CARBS?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) FAT?: string | null;
}
export class ItemScoreDto {
  @ApiProperty({ type: Number, description: 'Gustos y variedad, de 0 a 1.' })
  taste!: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Nutrición de 0 a 1; null sin objetivos.',
  })
  nutrition!: number | null;
  @ApiProperty({ type: Number, description: 'Compras de 0 a 1.' })
  shopping!: number;
  @ApiProperty({ type: Number }) total!: number;
  @ApiProperty({
    type: DeviationsDto,
    description:
      'Aporte por porción menos objetivo del turno, exacto. null si el aporte es desconocido.',
  })
  deviations!: DeviationsDto;
  @ApiProperty({ type: [String] }) unknown!: string[];
}
class PlanRecipeDto {
  @ApiProperty({ type: String, format: 'uuid' }) recipeId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) versionId!: string;
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: String }) title!: string;
  @ApiProperty({ type: String }) group!: string;
}
export class PlanItemDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'date' }) date!: string;
  @ApiProperty({ enum: SLOTS, enumName: 'MealSlot' })
  slot!: (typeof SLOTS)[number];
  @ApiProperty({
    enum: ITEM_STATUSES,
    enumName: 'MealItemStatus',
    description:
      'PLANNED vigente, UNFILLED sin asignar, REMOVED eliminada, AWAY fuera de casa. Sólo una PLANNED compatible computa.',
  })
  status!: ItemStatus;
  @ApiProperty({ type: PlanRecipeDto, nullable: true })
  recipe!: PlanRecipeDto | null;
  @ApiProperty({ type: Number, nullable: true }) servings!: number | null;
  @ApiProperty({
    enum: UNFILLED,
    enumName: 'UnfilledReason',
    nullable: true,
    description:
      'NO_ELIGIBLE_RECIPES, REPEAT_INTERVAL o INCOMPATIBLE (al duplicar con restricciones nuevas).',
  })
  reason!: (typeof UNFILLED)[number] | null;
  @ApiProperty({ type: ItemScoreDto, nullable: true })
  score!: ItemScoreDto | null;
  @ApiProperty({ type: Boolean, description: 'Elegida por la persona.' })
  manual!: boolean;
  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      'Compatibilidad con las restricciones actuales; null si no hay receta.',
  })
  compatible!: boolean | null;
  @ApiProperty({
    enum: EXCLUSION_REASONS,
    enumName: 'ExclusionReason',
    isArray: true,
  })
  incompatibleReasons!: ExclusionReason[];
  @ApiProperty({
    type: NutrientValuesDto,
    nullable: true,
    description: 'Aporte por porción; null si no hay receta.',
  })
  perServing!: NutrientValuesDto | null;
}
class ExclusionReasonsDto {
  @ApiPropertyOptional({ type: Number }) UNAVAILABLE_INGREDIENT?: number;
  @ApiPropertyOptional({ type: Number }) INCOMPLETE_RECIPE?: number;
  @ApiPropertyOptional({ type: Number }) INSUFFICIENT_EVIDENCE?: number;
  @ApiPropertyOptional({ type: Number }) REJECTED_INGREDIENT?: number;
  @ApiPropertyOptional({ type: Number }) ALLERGEN?: number;
  @ApiPropertyOptional({ type: Number }) DIET?: number;
}
class ExclusionsDto {
  @ApiProperty({ type: Number }) candidates!: number;
  @ApiProperty({ type: Number }) eligible!: number;
  @ApiProperty({ type: ExclusionReasonsDto }) reasons!: ExclusionReasonsDto;
}
class CountsDto {
  @ApiProperty({ type: Number }) planned!: number;
  @ApiProperty({ type: Number }) unfilled!: number;
  @ApiProperty({ type: Number }) removed!: number;
  @ApiProperty({ type: Number }) away!: number;
  @ApiProperty({
    type: Number,
    description: 'Planificadas incompatibles con las restricciones actuales.',
  })
  incompatible!: number;
}
class DayTotalDto {
  @ApiProperty({ type: String, format: 'date' }) date!: string;
  @ApiProperty({ type: Number, description: 'Comidas que computan.' })
  meals!: number;
  @ApiProperty({
    type: NutrientValuesDto,
    description:
      'Aporte por persona del día. null si alguna comida tiene el dato desconocido.',
  })
  totals!: NutrientValuesDto;
}
export class PlanSummaryDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ enum: PLAN_STATUSES, enumName: 'MealPlanStatus' })
  status!: (typeof PLAN_STATUSES)[number];
  @ApiProperty({ type: String, format: 'date' }) startDate!: string;
  @ApiProperty({ type: Number }) days!: number;
  @ApiProperty({ type: Number }) people!: number;
  @ApiProperty({ enum: PRESETS, enumName: 'PlanningPreset' }) preset!: Preset;
  @ApiProperty({ type: PlanWeightsDto }) weights!: PlanWeightsDto;
  @ApiProperty({ type: Number }) seed!: number;
  @ApiProperty({ type: String }) algorithmVersion!: string;
  @ApiProperty({ type: Number }) preferencesRevision!: number;
  @ApiProperty({ type: Number }) restrictionsRevision!: number;
  @ApiProperty({
    type: Number,
    description: 'Comidas asignadas al crear el plan.',
  })
  filledCount!: number;
  @ApiProperty({ type: Number }) unfilledCount!: number;
  @ApiProperty({
    type: Number,
    description: 'Revisión del plan para editar (expectedRevision).',
  })
  revision!: number;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  activatedAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  archivedAt!: string | null;
  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Plan del que se copió.',
  })
  sourcePlanId!: string | null;
}
export class PlanDto extends PlanSummaryDto {
  @ApiProperty({ type: ExclusionsDto }) exclusions!: ExclusionsDto;
  @ApiProperty({ type: CountsDto }) counts!: CountsDto;
  @ApiProperty({ type: [DayTotalDto] }) dayTotals!: DayTotalDto[];
  @ApiProperty({
    type: Boolean,
    description: 'Las restricciones cambiaron desde que se creó el plan.',
  })
  restrictionsOutdated!: boolean;
  @ApiProperty({ type: [PlanItemDto] }) items!: PlanItemDto[];
}
export class PlanPageDto {
  @ApiProperty({ type: [PlanSummaryDto] }) items!: PlanSummaryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
class ScaledLineDto {
  @ApiProperty({ type: String }) ingredientId!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({
    type: String,
    description: 'Cantidad escalada a las porciones de la comida.',
  })
  quantity!: string;
  @ApiProperty({ type: String }) unit!: string;
  @ApiProperty({ type: String }) state!: string;
}
class ItemNutrientDto {
  @ApiProperty({ type: String, nullable: true }) total!: string | null;
  @ApiProperty({ type: String, nullable: true }) perServing!: string | null;
}
class ItemNutritionDto {
  @ApiProperty({ type: ItemNutrientDto }) KCAL!: ItemNutrientDto;
  @ApiProperty({ type: ItemNutrientDto }) PROTEIN!: ItemNutrientDto;
  @ApiProperty({ type: ItemNutrientDto }) CARBS!: ItemNutrientDto;
  @ApiProperty({ type: ItemNutrientDto }) FAT!: ItemNutrientDto;
}
export class PlanItemDetailDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ITEM_STATUSES, enumName: 'MealItemStatus' })
  status!: ItemStatus;
  @ApiProperty({ type: Number, nullable: true }) servings!: number | null;
  @ApiProperty({ type: [ScaledLineDto] }) lines!: ScaledLineDto[];
  @ApiProperty({ type: ItemNutritionDto, nullable: true })
  nutrition!: ItemNutritionDto | null;
}
export class AlternativeDto {
  @ApiProperty({ type: String, format: 'uuid' }) versionId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) recipeId!: string;
  @ApiProperty({ type: String }) title!: string;
  @ApiProperty({ type: String }) group!: string;
  @ApiProperty({ type: ItemScoreDto }) score!: ItemScoreDto;
}

const iso = (d: Date | null) => d?.toISOString() ?? null;
export const toSummaryDto = (p: PlanSummary): PlanSummaryDto => ({
  ...p,
  createdAt: p.createdAt.toISOString(),
  activatedAt: iso(p.activatedAt),
  archivedAt: iso(p.archivedAt),
});
const toItemDto = (i: PlanItemView): PlanItemDto => ({
  id: i.id,
  date: i.date,
  slot: i.slot,
  status: i.status,
  recipe:
    i.recipe && i.versionId ? { ...i.recipe, versionId: i.versionId } : null,
  servings: i.servings,
  reason: i.reason as PlanItemDto['reason'],
  score: i.score,
  manual: i.manual,
  compatible: i.compatible,
  incompatibleReasons: i.incompatibleReasons,
  perServing: i.perServing,
});
export const toPlanDto = (p: PlanView): PlanDto => ({
  ...toSummaryDto(p),
  exclusions: p.exclusions,
  counts: p.counts,
  dayTotals: p.dayTotals,
  restrictionsOutdated: p.restrictionsOutdated,
  items: p.items.map(toItemDto),
});
