import { Controller, Get, Inject } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { PRISMA, type Db } from '../db/prisma.js';

// Modelo de lectura sin reglas de negocio: consulta directa del catálogo normalizado.
class CodeLabelDto {
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: String }) label!: string;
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
  @Get('shopping-categories')
  @ApiOkResponse({ type: [CodeLabelDto] })
  categories(): Promise<CodeLabelDto[]> {
    return this.db.shoppingCategory.findMany({
      select: { code: true, label: true },
      orderBy: { code: 'asc' },
    });
  }
}
