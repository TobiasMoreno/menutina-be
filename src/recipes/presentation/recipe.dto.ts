import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  FOOD_STATES,
  UNITS,
  type FoodState,
  type MissingReason,
  type Nutrition,
  type Unit,
} from '../../ingredients/domain/composition.js';
import {
  EvidenceDto,
  toEvidenceDto,
} from '../../ingredients/presentation/evidence.dto.js';
import { RECIPE_LIMITS } from '../domain/recipe.js';
import type {
  Evaluation,
  VersionRecord,
} from '../application/recipes.service.js';

export const QUANTITY = /^\d{1,10}(\.\d{1,6})?$/;
const CODE = /^[a-z_]{1,32}$/;

export class RecipeLineInputDto {
  @ApiProperty({ type: String, maxLength: 64 })
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  @MaxLength(64)
  ingredientId!: string;
  @ApiProperty({
    type: String,
    pattern: QUANTITY.source,
    description: 'Decimal positivo como texto, hasta 6 decimales.',
    example: '250',
  })
  @Matches(QUANTITY)
  quantity!: string;
  @ApiProperty({ enum: UNITS, enumName: 'MeasureUnit' })
  @IsIn(UNITS)
  unit!: Unit;
  @ApiProperty({ enum: FOOD_STATES, enumName: 'FoodState' })
  @IsIn(FOOD_STATES)
  state!: FoodState;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 120 })
  @IsOptional()
  @ValidateIf((o: RecipeLineInputDto) => o.note !== null)
  @IsString()
  @MaxLength(120)
  note?: string | null;
}
export class RecipeInputDto {
  @ApiProperty({ type: String, minLength: 3, maxLength: 120 })
  @IsString()
  @MaxLength(200)
  title!: string;
  @ApiProperty({ type: String, maxLength: 1000 })
  @IsString()
  @MaxLength(1000)
  description!: string;
  @ApiProperty({ type: [String], minItems: 1, maxItems: 30 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(RECIPE_LIMITS.steps[1])
  @IsString({ each: true })
  @MaxLength(1000, { each: true })
  steps!: string[];
  @ApiProperty({
    type: Number,
    minimum: 1,
    maximum: 24,
    description: 'Porciones originales de la receta.',
  })
  @IsInt()
  @Min(1)
  @Max(RECIPE_LIMITS.servings[1])
  servings!: number;
  @ApiProperty({ type: String, description: 'Grupo editorial principal.' })
  @Matches(CODE)
  group!: string;
  @ApiProperty({ type: [String], maxItems: 10 })
  @IsArray()
  @ArrayMaxSize(RECIPE_LIMITS.tags)
  @IsString({ each: true })
  @MaxLength(32, { each: true })
  tags!: string[];
  @ApiProperty({ type: [RecipeLineInputDto], minItems: 1, maxItems: 40 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(RECIPE_LIMITS.lines[1])
  @ValidateNested({ each: true })
  @Type(() => RecipeLineInputDto)
  lines!: RecipeLineInputDto[];
}
export const toRecipeInput = (dto: RecipeInputDto) => ({
  ...dto,
  lines: dto.lines.map((l) => ({ ...l, note: l.note ?? null })),
});

class RecipeLineDto {
  @ApiProperty({ type: String }) ingredientId!: string;
  @ApiProperty({ type: String }) ingredientName!: string;
  @ApiProperty({
    type: Boolean,
    description: 'Disponibilidad actual del alimento.',
  })
  available!: boolean;
  @ApiProperty({ type: String, example: '250' }) quantity!: string;
  @ApiProperty({ enum: UNITS, enumName: 'MeasureUnit' }) unit!: Unit;
  @ApiProperty({ enum: FOOD_STATES, enumName: 'FoodState' })
  state!: FoodState;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
}
export class RecipeVersionDto {
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: String }) title!: string;
  @ApiProperty({ type: String }) description!: string;
  @ApiProperty({ type: [String] }) steps!: string[];
  @ApiProperty({ type: Number }) servings!: number;
  @ApiProperty({ type: String }) group!: string;
  @ApiProperty({ type: [String] }) tags!: string[];
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Imagen editorial: GET /recipe-images/{id}.',
  })
  imageId!: string | null;
  @ApiProperty({ type: [RecipeLineDto] }) lines!: RecipeLineDto[];
}
const MISSING = [
  'NO_VALUE',
  'NO_DENSITY',
  'NO_UNIT_WEIGHT',
  'NO_YIELD',
  'NO_EDIBLE_FRACTION',
] as const;
class MissingDto {
  @ApiProperty({ type: String }) ingredientId!: string;
  @ApiProperty({ enum: MISSING, enumName: 'MissingReason' })
  reason!: MissingReason;
}
class NutrientTotalDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Total de la receta como decimal exacto. null si falta algún dato: nunca se asume cero.',
  })
  total!: string | null;
  @ApiProperty({ type: String, nullable: true }) perServing!: string | null;
  @ApiProperty({ type: [MissingDto] }) missing!: MissingDto[];
}
class NutritionDto {
  @ApiProperty({ type: NutrientTotalDto, description: 'kcal' })
  kcal!: NutrientTotalDto;
  @ApiProperty({ type: NutrientTotalDto, description: 'g' })
  protein!: NutrientTotalDto;
  @ApiProperty({ type: NutrientTotalDto, description: 'g' })
  carbs!: NutrientTotalDto;
  @ApiProperty({ type: NutrientTotalDto, description: 'g' })
  fat!: NutrientTotalDto;
}
export class EvaluationDto {
  @ApiProperty({ type: EvidenceDto }) evidence!: EvidenceDto;
  @ApiProperty({ type: NutritionDto }) nutrition!: NutritionDto;
  @ApiProperty({
    type: [String],
    description: 'Alimentos no disponibles: la versión no es elegible.',
  })
  unavailable!: string[];
}
const toNutritionDto = (n: Nutrition): NutritionDto => ({
  kcal: n.KCAL,
  protein: n.PROTEIN,
  carbs: n.CARBS,
  fat: n.FAT,
});
export const toEvaluationDto = (e: Evaluation): EvaluationDto => ({
  evidence: toEvidenceDto(e.evidence),
  nutrition: toNutritionDto(e.nutrition),
  unavailable: e.unavailable,
});
export function toVersionDto(v: VersionRecord): RecipeVersionDto {
  return {
    version: v.version,
    title: v.title,
    description: v.description,
    steps: v.steps,
    servings: v.servings,
    group: v.group,
    tags: v.tags,
    createdAt: v.createdAt.toISOString(),
    imageId: v.imageId,
    lines: v.lines.map((l) => ({
      ingredientId: l.ingredientId,
      ingredientName: v.ingredients.get(l.ingredientId)?.name ?? l.ingredientId,
      available: v.ingredients.get(l.ingredientId)?.available ?? false,
      quantity: l.quantity.toDecimal(6),
      unit: l.unit,
      state: l.state,
      note: l.note,
    })),
  };
}
