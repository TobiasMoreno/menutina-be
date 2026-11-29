import { Body, Controller, Get, Inject, Put } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CurrentMember } from '../../auth/presentation/identity.js';
import type { Member } from '../../auth/application/identity.js';
import {
  PreferencesService,
  type StoredPreferences,
} from '../application/preferences.service.js';
import {
  DIETS,
  INGREDIENT_KINDS,
  LIMITS,
  PRESETS,
  RESTRICTION_KINDS,
  type Diet,
  type IngredientKind,
  type Preset,
  type RestrictionKind,
} from '../domain/preferences.js';

class WeightsDto {
  @ApiProperty({ type: Number, minimum: 0, maximum: 10 })
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 3 })
  @Min(0)
  @Max(10)
  taste!: number;
  @ApiProperty({ type: Number, minimum: 0, maximum: 10 })
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 3 })
  @Min(0)
  @Max(10)
  nutrition!: number;
  @ApiProperty({ type: Number, minimum: 0, maximum: 10 })
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 3 })
  @Min(0)
  @Max(10)
  shopping!: number;
}
class IngredientPreferenceDto {
  @ApiProperty({ type: String, maxLength: 64, pattern: '^[a-z0-9-]{1,64}$' })
  @IsString()
  @Matches(/^[a-z0-9-]{1,64}$/)
  ingredientId!: string;
  @ApiProperty({ enum: INGREDIENT_KINDS, enumName: 'IngredientPreferenceKind' })
  @IsIn(INGREDIENT_KINDS)
  kind!: IngredientKind;
}
class RestrictionDto {
  @ApiProperty({ type: String, maxLength: 32, pattern: '^[a-z_]{1,32}$' })
  @IsString()
  @Matches(/^[a-z_]{1,32}$/)
  allergen!: string;
  @ApiProperty({ enum: RESTRICTION_KINDS, enumName: 'RestrictionKind' })
  @IsIn(RESTRICTION_KINDS)
  kind!: RestrictionKind;
}
class GroupFrequencyDto {
  @ApiProperty({ type: String, maxLength: 32, pattern: '^[a-z_]{1,32}$' })
  @IsString()
  @Matches(/^[a-z_]{1,32}$/)
  group!: string;
  @ApiProperty({ type: Number, minimum: 0, maximum: LIMITS.perWeek[1] })
  @IsInt()
  @Min(0)
  @Max(LIMITS.perWeek[1])
  perWeek!: number;
}
class PreferencesFieldsDto {
  @ApiProperty({ type: Number, minimum: 1, maximum: LIMITS.people[1] })
  @IsInt()
  @Min(1)
  @Max(LIMITS.people[1])
  people!: number;
  @ApiProperty({ enum: DIETS, enumName: 'Diet' })
  @IsIn(DIETS)
  diet!: Diet;
  @ApiProperty({
    type: Number,
    minimum: 0,
    maximum: LIMITS.minRepeatDays[1],
    description: 'Días mínimos antes de repetir una receta.',
  })
  @IsInt()
  @Min(0)
  @Max(LIMITS.minRepeatDays[1])
  minRepeatDays!: number;
  @ApiProperty({ enum: PRESETS, enumName: 'PlanningPreset' })
  @IsIn(PRESETS)
  preset!: Preset;
  @ApiProperty({ type: [IngredientPreferenceDto], maxItems: 300 })
  @IsArray()
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => IngredientPreferenceDto)
  ingredients!: IngredientPreferenceDto[];
  @ApiProperty({
    type: [RestrictionDto],
    maxItems: 30,
    description: 'Alergias e intolerancias. Obligatorias, nunca se relajan.',
  })
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => RestrictionDto)
  restrictions!: RestrictionDto[];
  @ApiProperty({ type: [GroupFrequencyDto], maxItems: 30 })
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => GroupFrequencyDto)
  groupFrequencies!: GroupFrequencyDto[];
}
class SavePreferencesDto extends PreferencesFieldsDto {
  @ApiPropertyOptional({
    type: WeightsDto,
    description: 'Sólo con preset CUSTOM.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => WeightsDto)
  weights?: WeightsDto;
  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 1,
    description: 'Revisión vista. null para la configuración inicial.',
  })
  @ValidateIf((o: SavePreferencesDto) => o.expectedRevision !== null)
  @IsInt()
  @Min(1)
  expectedRevision!: number | null;
  @ApiPropertyOptional({
    type: Boolean,
    description: 'Marca el onboarding como terminado.',
  })
  @IsOptional()
  @IsBoolean()
  completeOnboarding?: boolean;
}
class PreferencesDto extends PreferencesFieldsDto {
  @ApiProperty({ type: WeightsDto }) weights!: WeightsDto;
  @ApiProperty({ type: Number }) revision!: number;
  @ApiProperty({
    type: Number,
    description: 'Aumenta sólo cuando cambian restricciones obligatorias.',
  })
  restrictionsRevision!: number;
  @ApiProperty({ type: Boolean }) onboardingCompleted!: boolean;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: string;
}
class SavePreferencesResultDto {
  @ApiProperty({ type: PreferencesDto }) preferences!: PreferencesDto;
  @ApiProperty({
    type: Boolean,
    description:
      'Cambiaron alimentación, rechazados o alergias. Los planes activos deben revalidarse.',
  })
  restrictionsChanged!: boolean;
}
function toDto(p: StoredPreferences): PreferencesDto {
  return {
    people: p.people,
    diet: p.diet,
    minRepeatDays: p.minRepeatDays,
    preset: p.preset,
    weights: p.weights,
    ingredients: p.ingredients,
    restrictions: p.restrictions,
    groupFrequencies: p.groupFrequencies,
    revision: p.revision,
    restrictionsRevision: p.restrictionsRevision,
    onboardingCompleted: p.onboardingCompletedAt !== null,
    updatedAt: p.updatedAt.toISOString(),
  };
}

@ApiTags('Preferencias')
@ApiBearerAuth()
@Controller('me/preferences')
export class PreferencesController {
  constructor(
    @Inject(PreferencesService) private readonly service: PreferencesService,
  ) {}
  @Get()
  @ApiOkResponse({ type: PreferencesDto })
  async get(@CurrentMember() member: Member): Promise<PreferencesDto> {
    return toDto(await this.service.get(member.id));
  }
  @Put()
  @ApiOperation({
    summary: 'Guardar el hogar, gustos, restricciones y prioridades',
    description:
      'Reemplaza el documento completo. Responde 409 si expectedRevision no es la vigente.',
  })
  @ApiOkResponse({ type: SavePreferencesResultDto })
  async save(
    @CurrentMember() member: Member,
    @Body() body: SavePreferencesDto,
  ): Promise<SavePreferencesResultDto> {
    const { expectedRevision, completeOnboarding, ...input } = body;
    const result = await this.service.save(
      member.id,
      input,
      expectedRevision,
      completeOnboarding ?? false,
    );
    return {
      preferences: toDto(result.preferences),
      restrictionsChanged: result.restrictionsChanged,
    };
  }
}
