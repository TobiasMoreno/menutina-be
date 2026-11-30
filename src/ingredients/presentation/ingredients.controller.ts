import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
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
import { AdminOnly, CurrentMember } from '../../auth/presentation/identity.js';
import type { Member } from '../../auth/application/identity.js';
import {
  IngredientsService,
  type IngredientRecord,
  type WithEvidence,
} from '../application/ingredients.service.js';
import { DIETS, type Diet } from '../../preferences/domain/preferences.js';
import { EvidenceDto, toEvidenceDto } from './evidence.dto.js';
import {
  FACTOR_KINDS,
  FOOD_STATES,
  MAX_COMPOSITION_ROWS,
  NUTRIENTS,
  type Composition,
  type FactorKind,
  type FoodState,
  type Nutrient,
} from '../domain/composition.js';
import {
  INGREDIENT_FORMS,
  MAX_ALIASES,
  MAX_COMPONENTS,
  PERISHABILITY,
  type IngredientForm,
  type Perishability,
} from '../domain/ingredient.js';

const ID_PATTERN = '^[a-z0-9]+(-[a-z0-9]+)*$';
const CODE = /^[a-z_]{1,32}$/;

export class IngredientDto {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ enum: INGREDIENT_FORMS, enumName: 'IngredientForm' })
  form!: IngredientForm;
  @ApiProperty({ type: String, description: 'Código del rubro de compra.' })
  shoppingCategory!: string;
  @ApiProperty({ enum: PERISHABILITY, enumName: 'Perishability' })
  perishability!: Perishability;
  @ApiProperty({ type: Boolean }) available!: boolean;
  @ApiProperty({ type: [String] }) aliases!: string[];
  @ApiProperty({ type: EvidenceDto }) evidence!: EvidenceDto;
}
class IngredientPageDto {
  @ApiProperty({ type: [IngredientDto] }) items!: IngredientDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Cursor opaco de la página siguiente.',
  })
  nextCursor!: string | null;
}
class AdminIngredientDto extends IngredientDto {
  @ApiProperty({ type: String }) source!: string;
  @ApiProperty({ type: [String], description: 'Alérgenos propios.' })
  ownAllergens!: string[];
  @ApiProperty({ type: [String] }) components!: string[];
  @ApiProperty({
    enum: DIETS,
    enumName: 'Diet',
    nullable: true,
    description: 'Clase propia, sin contar componentes.',
  })
  ownDietClass!: Diet | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  coverageReviewedAt!: string | null;
  @ApiProperty({ type: Number }) revision!: number;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: string;
}
class AdminIngredientPageDto {
  @ApiProperty({ type: [AdminIngredientDto] }) items!: AdminIngredientDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}

class SearchQueryDto {
  @ApiPropertyOptional({
    type: String,
    maxLength: 60,
    description: 'Coincide con nombre o alias, sin distinguir tildes.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  q?: string;
  @ApiPropertyOptional({ enum: INGREDIENT_FORMS, enumName: 'IngredientForm' })
  @IsOptional()
  @IsIn(INGREDIENT_FORMS)
  form?: IngredientForm;
  @ApiPropertyOptional({ type: String, maxLength: 32 })
  @IsOptional()
  @Matches(CODE)
  category?: string;
  @ApiPropertyOptional({
    type: String,
    description:
      'IDs separados por coma para resolver una selección guardada (hasta 300). Ignora los demás filtros e incluye no disponibles.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',').filter(Boolean) : value,
  )
  @IsArray()
  @ArrayMaxSize(300)
  @Matches(/^[a-z0-9-]{1,64}$/, { each: true })
  ids?: string[];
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

class IngredientFieldsDto {
  @ApiProperty({ type: String, minLength: 2, maxLength: 120 })
  @IsString()
  @MaxLength(120)
  name!: string;
  @ApiProperty({ enum: INGREDIENT_FORMS, enumName: 'IngredientForm' })
  @IsIn(INGREDIENT_FORMS)
  form!: IngredientForm;
  @ApiProperty({ type: String, maxLength: 32, pattern: CODE.source })
  @Matches(CODE)
  shoppingCategory!: string;
  @ApiProperty({ enum: PERISHABILITY, enumName: 'Perishability' })
  @IsIn(PERISHABILITY)
  perishability!: Perishability;
  @ApiProperty({ type: Boolean })
  @IsBoolean()
  available!: boolean;
  @ApiProperty({
    type: String,
    minLength: 2,
    maxLength: 120,
    description: 'Procedencia del registro editorial.',
  })
  @IsString()
  @MaxLength(120)
  source!: string;
  @ApiProperty({ type: [String], maxItems: MAX_ALIASES })
  @IsArray()
  @ArrayMaxSize(MAX_ALIASES)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  aliases!: string[];
  @ApiProperty({
    type: [String],
    maxItems: 20,
    description: 'Alérgenos propios; los de componentes se heredan.',
  })
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(CODE, { each: true })
  allergens!: string[];
  @ApiProperty({ type: [String], maxItems: MAX_COMPONENTS })
  @IsArray()
  @ArrayMaxSize(MAX_COMPONENTS)
  @Matches(new RegExp(ID_PATTERN), { each: true })
  @MaxLength(64, { each: true })
  components!: string[];
  @ApiProperty({
    enum: DIETS,
    enumName: 'Diet',
    nullable: true,
    description:
      'Alimentación más restrictiva que acepta el alimento por sí mismo.',
  })
  @ValidateIf((o: IngredientFieldsDto) => o.dietClass !== null)
  @IsIn(DIETS)
  dietClass!: Diet | null;
  @ApiProperty({
    type: Boolean,
    description:
      'Declara revisados alérgenos propios, clase de alimentación y componentes. Sin revisión la evidencia es incompleta.',
  })
  @IsBoolean()
  coverageReviewed!: boolean;
}
class CreateIngredientDto extends IngredientFieldsDto {
  @ApiProperty({ type: String, maxLength: 64, pattern: ID_PATTERN })
  @Matches(new RegExp(ID_PATTERN))
  @MaxLength(64)
  id!: string;
}
class UpdateIngredientDto extends IngredientFieldsDto {
  @ApiProperty({ type: Number, minimum: 1 })
  @IsInt()
  @Min(1)
  expectedRevision!: number;
}

const DECIMAL = /^\d{1,10}(\.\d{1,6})?$/;
class NutrientValueDto {
  @ApiProperty({ enum: NUTRIENTS, enumName: 'Nutrient' })
  @IsIn(NUTRIENTS)
  nutrient!: Nutrient;
  @ApiProperty({ enum: FOOD_STATES, enumName: 'FoodState' })
  @IsIn(FOOD_STATES)
  state!: FoodState;
  @ApiProperty({
    type: String,
    pattern: DECIMAL.source,
    description:
      'Por 100 g de porción comestible en el estado indicado: kcal o gramos. Decimal como texto, hasta 4 decimales.',
    example: '360.5',
  })
  @Matches(DECIMAL)
  per100g!: string;
  @ApiProperty({
    type: String,
    maxLength: 160,
    description: 'Fuente identificable: tabla, registro, edición y fecha.',
  })
  @IsString()
  @MaxLength(160)
  source!: string;
}
class FactorDto {
  @ApiProperty({
    enum: FACTOR_KINDS,
    enumName: 'FactorKind',
    description:
      'DENSITY g/ml y UNIT_WEIGHT g por unidad en un estado; EDIBLE_FRACTION en crudo (≤1); YIELD de crudo a cocido.',
  })
  @IsIn(FACTOR_KINDS)
  kind!: FactorKind;
  @ApiProperty({ enum: FOOD_STATES, enumName: 'FoodState' })
  @IsIn(FOOD_STATES)
  fromState!: FoodState;
  @ApiProperty({ enum: FOOD_STATES, enumName: 'FoodState' })
  @IsIn(FOOD_STATES)
  toState!: FoodState;
  @ApiProperty({ type: String, pattern: DECIMAL.source, example: '2.5' })
  @Matches(DECIMAL)
  value!: string;
  @ApiProperty({ type: String, maxLength: 160 })
  @IsString()
  @MaxLength(160)
  source!: string;
}
class CompositionFieldsDto {
  @ApiProperty({ type: [NutrientValueDto], maxItems: MAX_COMPOSITION_ROWS })
  @IsArray()
  @ArrayMaxSize(MAX_COMPOSITION_ROWS)
  @ValidateNested({ each: true })
  @Type(() => NutrientValueDto)
  nutrients!: NutrientValueDto[];
  @ApiProperty({ type: [FactorDto], maxItems: MAX_COMPOSITION_ROWS })
  @IsArray()
  @ArrayMaxSize(MAX_COMPOSITION_ROWS)
  @ValidateNested({ each: true })
  @Type(() => FactorDto)
  factors!: FactorDto[];
}
class CompositionDto extends CompositionFieldsDto {
  @ApiProperty({ type: Number }) revision!: number;
}
class SaveCompositionDto extends CompositionFieldsDto {
  @ApiProperty({ type: Number, minimum: 1 })
  @IsInt()
  @Min(1)
  expectedRevision!: number;
}
function toCompositionDto(
  c: Composition & { revision: number },
): CompositionDto {
  return {
    revision: c.revision,
    nutrients: c.nutrients.map((n) => ({
      nutrient: n.nutrient,
      state: n.state,
      per100g: n.per100g.toDecimal(4),
      source: n.source,
    })),
    factors: c.factors.map((f) => ({
      kind: f.kind,
      fromState: f.fromState,
      toState: f.toState,
      value: f.value.toDecimal(6),
      source: f.source,
    })),
  };
}

export function toIngredientDto(
  r: WithEvidence<IngredientRecord>,
): IngredientDto {
  return {
    id: r.id,
    name: r.name,
    form: r.form,
    shoppingCategory: r.shoppingCategory,
    perishability: r.perishability,
    available: r.available,
    aliases: r.aliases.map((a) => a.alias),
    evidence: toEvidenceDto(r.evidence),
  };
}
function toAdminDto(r: WithEvidence<IngredientRecord>): AdminIngredientDto {
  return {
    ...toIngredientDto(r),
    source: r.source,
    ownAllergens: r.allergens,
    components: r.components,
    ownDietClass: r.dietClass,
    coverageReviewedAt: r.coverageReviewedAt?.toISOString() ?? null,
    revision: r.revision,
    updatedAt: r.updatedAt.toISOString(),
  };
}

@ApiTags('Catálogo')
@ApiBearerAuth()
@Controller('ingredients')
export class IngredientsController {
  constructor(
    @Inject(IngredientsService) private readonly service: IngredientsService,
  ) {}
  @Get()
  @ApiOperation({
    summary: 'Buscar alimentos disponibles por nombre, alias, forma o rubro',
  })
  @ApiOkResponse({ type: IngredientPageDto })
  async search(@Query() query: SearchQueryDto): Promise<IngredientPageDto> {
    if (query.ids)
      return {
        items: (await this.service.byIds(query.ids)).map(toIngredientDto),
        nextCursor: null,
      };
    const page = await this.service.search(query, query.limit ?? 20);
    return {
      items: page.items.map(toIngredientDto),
      nextCursor: page.nextCursor,
    };
  }
}

@ApiTags('Administración')
@ApiBearerAuth()
@AdminOnly()
@Controller('admin/ingredients')
export class AdminIngredientsController {
  constructor(
    @Inject(IngredientsService) private readonly service: IngredientsService,
  ) {}
  @Get()
  @ApiOperation({ summary: 'Listar alimentos, incluidos los no disponibles' })
  @ApiOkResponse({ type: AdminIngredientPageDto })
  async list(@Query() query: SearchQueryDto): Promise<AdminIngredientPageDto> {
    if (query.ids)
      return {
        items: (await this.service.byIds(query.ids)).map(toAdminDto),
        nextCursor: null,
      };
    const page = await this.service.search(query, query.limit ?? 20, true);
    return { items: page.items.map(toAdminDto), nextCursor: page.nextCursor };
  }
  @Get(':id')
  @ApiOkResponse({ type: AdminIngredientDto })
  async get(@Param('id') id: string): Promise<AdminIngredientDto> {
    return toAdminDto(await this.service.get(id));
  }
  @Post()
  @ApiOperation({
    summary: 'Crear un alimento',
    description: 'Auditado. 409 INGREDIENT_EXISTS si el ID ya existe.',
  })
  @ApiCreatedResponse({ type: AdminIngredientDto })
  async create(
    @CurrentMember() member: Member,
    @Body() body: CreateIngredientDto,
  ): Promise<AdminIngredientDto> {
    return toAdminDto(await this.service.create(member.id, body));
  }
  @Put(':id')
  @ApiOperation({
    summary: 'Reemplazar el documento editorial de un alimento',
    description: 'Auditado. 409 REVISION_CONFLICT si la revisión cambió.',
  })
  @ApiOkResponse({ type: AdminIngredientDto })
  async update(
    @CurrentMember() member: Member,
    @Param('id') id: string,
    @Body() body: UpdateIngredientDto,
  ): Promise<AdminIngredientDto> {
    const { expectedRevision, ...input } = body;
    return toAdminDto(
      await this.service.update(member.id, id, expectedRevision, input),
    );
  }
  @Get(':id/composition')
  @ApiOperation({ summary: 'Ficha de composición y factores del alimento' })
  @ApiOkResponse({ type: CompositionDto })
  async composition(@Param('id') id: string): Promise<CompositionDto> {
    return toCompositionDto(await this.service.composition(id));
  }
  @Put(':id/composition')
  @ApiOperation({
    summary: 'Reemplazar la ficha de composición',
    description:
      'Cada valor y factor exige fuente. Sube la revisión del alimento y se audita. 409 REVISION_CONFLICT si la revisión cambió.',
  })
  @ApiOkResponse({ type: CompositionDto })
  async saveComposition(
    @CurrentMember() member: Member,
    @Param('id') id: string,
    @Body() body: SaveCompositionDto,
  ): Promise<CompositionDto> {
    const { expectedRevision, ...input } = body;
    return toCompositionDto(
      await this.service.saveComposition(
        member.id,
        id,
        expectedRevision,
        input,
      ),
    );
  }
}
