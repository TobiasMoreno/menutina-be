import { Controller, Get, Inject, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PRISMA, type Db } from '../db/prisma.js';

// Modelo de lectura sin reglas de negocio: consulta directa del catálogo normalizado.
class CodeLabelDto {
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: String }) label!: string;
}
class IngredientDto {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: Boolean }) available!: boolean;
}
class IngredientQueryDto {
  @ApiPropertyOptional({ type: String, maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  q?: string;
  @ApiPropertyOptional({
    type: String,
    description: 'IDs separados por coma para resolver una selección.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',').filter(Boolean) : value,
  )
  @IsArray()
  @ArrayMaxSize(300)
  @Matches(/^[a-z0-9-]{1,64}$/, { each: true })
  ids?: string[];
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

@ApiTags('Catálogo')
@ApiBearerAuth()
@Controller()
export class CatalogController {
  constructor(@Inject(PRISMA) private readonly db: Db) {}
  @Get('allergens')
  @ApiOkResponse({ type: [CodeLabelDto] })
  allergens(): Promise<CodeLabelDto[]> {
    return this.db.allergen.findMany({
      select: { code: true, label: true },
      orderBy: [{ sort: 'asc' }, { code: 'asc' }],
    });
  }
  @Get('recipe-groups')
  @ApiOkResponse({ type: [CodeLabelDto] })
  groups(): Promise<CodeLabelDto[]> {
    return this.db.recipeGroup.findMany({
      select: { code: true, label: true },
      orderBy: [{ sort: 'asc' }, { code: 'asc' }],
    });
  }
  @Get('ingredients')
  @ApiOkResponse({ type: [IngredientDto] })
  ingredients(@Query() query: IngredientQueryDto): Promise<IngredientDto[]> {
    const q = query.q?.trim();
    return this.db.ingredient.findMany({
      select: { id: true, name: true, available: true },
      where: query.ids
        ? { id: { in: query.ids } }
        : {
            available: true,
            ...(q ? { name: { contains: q, mode: 'insensitive' } } : {}),
          },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: query.ids ? 300 : (query.limit ?? 50),
    });
  }
}
