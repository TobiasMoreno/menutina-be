import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { CurrentMember } from '../../auth/presentation/identity.js';
import type { Member } from '../../auth/application/identity.js';
import {
  EvidenceDto,
  toEvidenceDto,
} from '../../ingredients/presentation/evidence.dto.js';
import {
  RecipesService,
  type RecipeScope,
} from '../application/recipes.service.js';
import {
  EvaluationDto,
  RecipeInputDto,
  RecipeVersionDto,
  toEvaluationDto,
  toRecipeInput,
  toVersionDto,
} from './recipe.dto.js';

const SCOPES = ['mine', 'catalog', 'favorites'] as const;
const VISIBILITY = ['PRIVATE', 'CATALOG'] as const;
const ORIGIN = ['USER', 'EDITORIAL'] as const;

class RecipeListQueryDto {
  @ApiPropertyOptional({ enum: SCOPES, default: 'mine' })
  @IsOptional()
  @IsIn(SCOPES)
  scope?: RecipeScope;
  @ApiPropertyOptional({ type: String, maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  q?: string;
  @ApiPropertyOptional({ type: String, maxLength: 32 })
  @IsOptional()
  @Matches(/^[a-z_]{1,32}$/)
  group?: string;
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
class RecipeSummaryDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ enum: VISIBILITY, enumName: 'RecipeVisibility' })
  visibility!: (typeof VISIBILITY)[number];
  @ApiProperty({ type: Boolean }) favorite!: boolean;
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: String }) title!: string;
  @ApiProperty({ type: String }) group!: string;
  @ApiProperty({ type: Number }) servings!: number;
  @ApiProperty({ type: [String] }) tags!: string[];
  @ApiProperty({ type: EvidenceDto }) evidence!: EvidenceDto;
}
class RecipePageDto {
  @ApiProperty({ type: [RecipeSummaryDto] }) items!: RecipeSummaryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
class RecipeDetailDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ enum: VISIBILITY, enumName: 'RecipeVisibility' })
  visibility!: (typeof VISIBILITY)[number];
  @ApiProperty({ enum: ORIGIN, enumName: 'RecipeOrigin' })
  origin!: (typeof ORIGIN)[number];
  @ApiProperty({ type: Boolean, description: 'La persona es la titular.' })
  owned!: boolean;
  @ApiProperty({ type: Boolean }) favorite!: boolean;
  @ApiProperty({
    type: [Number],
    description: 'Versiones consultables por la titular.',
  })
  history!: number[];
  @ApiProperty({ type: RecipeVersionDto }) version!: RecipeVersionDto;
  @ApiProperty({ type: EvaluationDto }) evaluation!: EvaluationDto;
}
class VersionDetailDto {
  @ApiProperty({ type: RecipeVersionDto }) version!: RecipeVersionDto;
  @ApiProperty({ type: EvaluationDto }) evaluation!: EvaluationDto;
}
class UpdateRecipeDto extends RecipeInputDto {
  @ApiProperty({
    type: Number,
    minimum: 1,
    description: 'Versión vigente vista al editar.',
  })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}

type Detail = Awaited<ReturnType<RecipesService['get']>>;
const toDetailDto = (d: Detail): RecipeDetailDto => ({
  id: d.recipeId,
  visibility: d.visibility,
  origin: d.origin,
  owned: d.owned,
  favorite: d.favorite,
  history: d.history,
  version: toVersionDto(d.version),
  evaluation: toEvaluationDto(d.evaluation),
});
const uuid = new ParseUUIDPipe();

@ApiTags('Recetas')
@ApiBearerAuth()
@Controller('recipes')
export class RecipesController {
  constructor(
    @Inject(RecipesService) private readonly service: RecipesService,
  ) {}
  @Get()
  @ApiOperation({
    summary: 'Listar recetas propias, del catálogo publicado o favoritas',
    description:
      'Sólo versiones accesibles: la visibilidad se filtra antes de paginar.',
  })
  @ApiOkResponse({ type: RecipePageDto })
  async list(
    @CurrentMember() member: Member,
    @Query() query: RecipeListQueryDto,
  ): Promise<RecipePageDto> {
    const page = await this.service.list(
      member.id,
      { ...query, scope: query.scope ?? 'mine' },
      query.limit ?? 20,
    );
    return {
      items: page.items.map((i) => ({
        id: i.recipeId,
        visibility: i.visibility,
        favorite: i.favorite,
        version: i.version,
        title: i.title,
        group: i.group,
        servings: i.servings,
        tags: i.tags,
        evidence: toEvidenceDto(i.evidence),
      })),
      nextCursor: page.nextCursor,
    };
  }
  @Post()
  @ApiOperation({
    summary: 'Crear una receta privada',
    description:
      'Valida grupo e ingredientes disponibles por ID. 422 UNKNOWN_REFERENCE o UNAVAILABLE_INGREDIENT.',
  })
  @ApiCreatedResponse({ type: RecipeDetailDto })
  async create(
    @CurrentMember() member: Member,
    @Body() body: RecipeInputDto,
  ): Promise<RecipeDetailDto> {
    return toDetailDto(
      await this.service.create(member.id, toRecipeInput(body)),
    );
  }
  @Get(':id')
  @ApiOperation({
    summary: 'Ver la versión accesible de una receta',
    description: 'Una receta ajena o borrada responde 404.',
  })
  @ApiOkResponse({ type: RecipeDetailDto })
  async get(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
  ): Promise<RecipeDetailDto> {
    return toDetailDto(await this.service.get(member.id, id));
  }
  @Put(':id')
  @ApiOperation({
    summary: 'Editar una receta propia creando una versión nueva',
    description:
      'Envía el documento completo. Las versiones anteriores no cambian. 409 VERSION_CONFLICT si expectedVersion no es la vigente.',
  })
  @ApiOkResponse({ type: RecipeDetailDto })
  async update(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Body() body: UpdateRecipeDto,
  ): Promise<RecipeDetailDto> {
    const { expectedVersion, ...input } = body;
    return toDetailDto(
      await this.service.update(
        member.id,
        id,
        expectedVersion,
        toRecipeInput(input),
      ),
    );
  }
  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Borrar una receta propia',
    description:
      'La retira de futuras selecciones y conserva sus versiones para planes del titular.',
  })
  @ApiNoContentResponse()
  async delete(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
  ): Promise<void> {
    await this.service.delete(member.id, id);
  }
  @Get(':id/versions/:version')
  @ApiOperation({
    summary: 'Consultar una versión anterior de una receta propia',
  })
  @ApiOkResponse({ type: VersionDetailDto })
  async version(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Param('version', ParseIntPipe) version: number,
  ): Promise<VersionDetailDto> {
    const found = await this.service.version(member.id, id, version);
    return {
      version: toVersionDto(found.version),
      evaluation: toEvaluationDto(found.evaluation),
    };
  }
}

@ApiTags('Recetas')
@ApiBearerAuth()
@Controller('favorites')
export class FavoritesController {
  constructor(
    @Inject(RecipesService) private readonly service: RecipesService,
  ) {}
  @Put(':recipeId')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Marcar como favorita',
    description: 'Idempotente. 404 si la receta no es accesible.',
  })
  @ApiNoContentResponse()
  async add(
    @CurrentMember() member: Member,
    @Param('recipeId', uuid) recipeId: string,
  ): Promise<void> {
    await this.service.favorite(member.id, recipeId);
  }
  @Delete(':recipeId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Quitar de favoritas', description: 'Idempotente.' })
  @ApiNoContentResponse()
  async remove(
    @CurrentMember() member: Member,
    @Param('recipeId', uuid) recipeId: string,
  ): Promise<void> {
    await this.service.unfavorite(member.id, recipeId);
  }
}
