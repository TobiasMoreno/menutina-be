import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Put,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { IsInt, IsNumber, Max, Min, ValidateIf } from 'class-validator';
import { CurrentMember } from '../../auth/presentation/identity.js';
import type { Member } from '../../auth/application/identity.js';
import { GoalsService, type GoalsView } from '../application/goals.service.js';
import { GOAL_LIMITS } from '../domain/goals.js';

const nullable = (key: string) => (o: Record<string, unknown>) =>
  o[key] !== null;
class GoalsFieldsDto {
  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: GOAL_LIMITS.kcal[0],
    maximum: GOAL_LIMITS.kcal[1],
    description: 'Calorías diarias. Entero.',
  })
  @ValidateIf(nullable('kcal'))
  @IsInt()
  @Min(GOAL_LIMITS.kcal[0])
  @Max(GOAL_LIMITS.kcal[1])
  kcal!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 0,
    maximum: GOAL_LIMITS.proteinG[1],
    description: 'Gramos diarios, un decimal.',
  })
  @ValidateIf(nullable('proteinG'))
  @IsNumber({ maxDecimalPlaces: 1, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(GOAL_LIMITS.proteinG[1])
  proteinG!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 0,
    maximum: GOAL_LIMITS.carbsG[1],
  })
  @ValidateIf(nullable('carbsG'))
  @IsNumber({ maxDecimalPlaces: 1, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(GOAL_LIMITS.carbsG[1])
  carbsG!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 0,
    maximum: GOAL_LIMITS.fatG[1],
  })
  @ValidateIf(nullable('fatG'))
  @IsNumber({ maxDecimalPlaces: 1, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(GOAL_LIMITS.fatG[1])
  fatG!: number | null;
  @ApiProperty({
    type: Number,
    minimum: 1,
    maximum: 100,
    description: 'Porcentaje del objetivo diario que cubren almuerzo y cena.',
  })
  @IsInt()
  @Min(1)
  @Max(100)
  coveragePct!: number;
  @ApiProperty({
    type: Number,
    minimum: 1,
    maximum: 99,
    description: 'Parte del almuerzo. La cena recibe 100 menos este valor.',
  })
  @IsInt()
  @Min(1)
  @Max(99)
  lunchSharePct!: number;
}
class SaveGoalsDto extends GoalsFieldsDto {
  @ApiProperty({ type: Number, nullable: true, minimum: 1 })
  @ValidateIf(nullable('expectedRevision'))
  @IsInt()
  @Min(1)
  expectedRevision!: number | null;
}
class MealTargetsDto {
  @ApiProperty({ type: String, nullable: true, example: '600' })
  kcal!: string | null;
  @ApiProperty({ type: String, nullable: true }) proteinG!: string | null;
  @ApiProperty({ type: String, nullable: true }) carbsG!: string | null;
  @ApiProperty({ type: String, nullable: true }) fatG!: string | null;
}
class PerMealDto {
  @ApiProperty({ type: MealTargetsDto }) lunch!: MealTargetsDto;
  @ApiProperty({ type: MealTargetsDto }) dinner!: MealTargetsDto;
}
class EnergyDto {
  @ApiProperty({ type: Number }) macroKcal!: number;
  @ApiProperty({ type: Number }) deviationPct!: number;
  @ApiProperty({ type: Boolean }) consistent!: boolean;
}
class GoalsDto extends GoalsFieldsDto {
  @ApiProperty({ type: Number }) revision!: number;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: string;
  @ApiProperty({
    type: PerMealDto,
    description: 'Objetivo por persona y turno, decimal exacto sin redondear.',
  })
  perMeal!: PerMealDto;
  @ApiProperty({
    type: EnergyDto,
    nullable: true,
    description: 'Coherencia kcal/macros con 4/4/9 cuando están los cuatro.',
  })
  energy!: EnergyDto | null;
}
function toDto({ goals, perMeal, energy }: GoalsView): GoalsDto {
  return {
    kcal: goals.kcal,
    proteinG: goals.proteinG,
    carbsG: goals.carbsG,
    fatG: goals.fatG,
    coveragePct: goals.coveragePct,
    lunchSharePct: goals.lunchSharePct,
    revision: goals.revision,
    updatedAt: goals.updatedAt.toISOString(),
    perMeal,
    energy,
  };
}

@ApiTags('Nutrición')
@ApiBearerAuth()
@Controller('me/nutrition-goals')
export class GoalsController {
  constructor(@Inject(GoalsService) private readonly service: GoalsService) {}
  @Get()
  @ApiOkResponse({ type: GoalsDto })
  async get(@CurrentMember() member: Member): Promise<GoalsDto> {
    return toDto(await this.service.get(member.id));
  }
  @Put()
  @ApiOperation({
    summary: 'Guardar objetivos manuales opcionales',
    description:
      'expectedRevision null crea. 409 ante revisión desactualizada.',
  })
  @ApiOkResponse({ type: GoalsDto })
  async save(
    @CurrentMember() member: Member,
    @Body() body: SaveGoalsDto,
  ): Promise<GoalsDto> {
    const { expectedRevision, ...input } = body;
    return toDto(await this.service.save(member.id, input, expectedRevision));
  }
  @Delete()
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Objetivos omitidos.' })
  async remove(@CurrentMember() member: Member): Promise<void> {
    await this.service.remove(member.id);
  }
}
