import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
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
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import type { Response } from 'express';
import { AdminOnly, CurrentMember } from '../../auth/presentation/identity.js';
import type { Member } from '../../auth/application/identity.js';
import { RuleViolation } from '../../shared/errors.js';
import {
  EDITORIAL_ACTIONS,
  IMAGE_LICENSES,
  IMAGE_LIMITS,
  REASON_MAX,
  RECIPE_STATUSES,
  type EditorialAction,
  type ImageLicense,
  type RecipeStatus,
} from '../domain/editorial.js';
import {
  EditorialService,
  type ImageRecord,
} from '../application/editorial.service.js';
import {
  EvaluationDto,
  RecipeInputDto,
  RecipeVersionDto,
  toEvaluationDto,
  toRecipeInput,
  toVersionDto,
} from './recipe.dto.js';

class EditorialRecipeInputDto extends RecipeInputDto {
  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Imagen subida previamente. Forma parte de la versión.',
  })
  @IsOptional()
  @ValidateIf((o: EditorialRecipeInputDto) => o.imageId !== null)
  @IsUUID()
  imageId?: string | null;
}
class NewDraftDto extends EditorialRecipeInputDto {
  @ApiProperty({
    type: Number,
    minimum: 1,
    description: 'Última versión vista.',
  })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}
class TransitionDto {
  @ApiProperty({ enum: EDITORIAL_ACTIONS, enumName: 'EditorialAction' })
  @IsIn(EDITORIAL_ACTIONS)
  action!: EditorialAction;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: REASON_MAX,
    description: 'Obligatorio para rechazar.',
  })
  @IsOptional()
  @ValidateIf((o: TransitionDto) => o.reason !== null)
  @IsString()
  @MaxLength(REASON_MAX)
  reason?: string | null;
}
class EditorialListQueryDto {
  @ApiPropertyOptional({ enum: RECIPE_STATUSES, enumName: 'RecipeStatus' })
  @IsOptional()
  @IsIn(RECIPE_STATUSES)
  status?: RecipeStatus;
  @ApiPropertyOptional({ type: String, maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  q?: string;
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
class EditorialEventDto {
  @ApiProperty({
    enum: RECIPE_STATUSES,
    enumName: 'RecipeStatus',
    nullable: true,
  })
  fromStatus!: RecipeStatus | null;
  @ApiProperty({ enum: RECIPE_STATUSES, enumName: 'RecipeStatus' })
  toStatus!: RecipeStatus;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  actorId!: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
}
class EditorialVersionDto {
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ enum: RECIPE_STATUSES, enumName: 'RecipeStatus' })
  status!: RecipeStatus;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  imageId!: string | null;
  @ApiProperty({ type: [EditorialEventDto] }) events!: EditorialEventDto[];
}
class EditorialRecipeDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: Number, nullable: true })
  publishedVersion!: number | null;
  @ApiProperty({ type: [EditorialVersionDto] })
  versions!: EditorialVersionDto[];
  @ApiProperty({ type: RecipeVersionDto, description: 'Última versión.' })
  latest!: RecipeVersionDto;
  @ApiProperty({ type: EvaluationDto }) evaluation!: EvaluationDto;
}
class EditorialSummaryDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String }) title!: string;
  @ApiProperty({ type: String }) group!: string;
  @ApiProperty({ type: Number }) latestVersion!: number;
  @ApiProperty({ enum: RECIPE_STATUSES, enumName: 'RecipeStatus' })
  latestStatus!: RecipeStatus;
  @ApiProperty({ type: Number, nullable: true })
  publishedVersion!: number | null;
}
class EditorialPageDto {
  @ApiProperty({ type: [EditorialSummaryDto] }) items!: EditorialSummaryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
class UploadImageDto {
  @ApiProperty({ enum: IMAGE_LICENSES, enumName: 'ImageLicense' })
  @IsIn(IMAGE_LICENSES)
  license!: ImageLicense;
  @ApiProperty({
    type: String,
    maxLength: 200,
    description: 'Autoría o procedencia de los derechos.',
  })
  @IsString()
  @MaxLength(200)
  credit!: string;
}
class RecipeImageDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: Number }) width!: number;
  @ApiProperty({ type: Number }) height!: number;
  @ApiProperty({ type: Number }) bytes!: number;
  @ApiProperty({ enum: IMAGE_LICENSES, enumName: 'ImageLicense' })
  license!: ImageLicense;
  @ApiProperty({ type: String }) credit!: string;
}

type Detail = Awaited<ReturnType<EditorialService['detail']>>;
const toEditorialDto = (d: Detail): EditorialRecipeDto => ({
  id: d.recipeId,
  publishedVersion: d.publishedVersion,
  versions: d.versions.map((v) => ({
    version: v.version,
    status: v.status,
    createdAt: v.createdAt.toISOString(),
    imageId: v.imageId,
    events: v.events.map((e) => ({
      ...e,
      createdAt: e.createdAt.toISOString(),
    })),
  })),
  latest: toVersionDto(d.latest),
  evaluation: toEvaluationDto(d.evaluation),
});
const toImageDto = (i: ImageRecord): RecipeImageDto => ({
  id: i.id,
  width: i.width,
  height: i.height,
  bytes: i.bytes,
  license: i.license,
  credit: i.credit,
});
const uuid = new ParseUUIDPipe();

@ApiTags('Administración')
@ApiBearerAuth()
@AdminOnly()
@Controller('admin/recipes')
export class AdminRecipesController {
  constructor(
    @Inject(EditorialService) private readonly service: EditorialService,
  ) {}
  @Get()
  @ApiOperation({ summary: 'Listar recetas de catálogo por estado' })
  @ApiOkResponse({ type: EditorialPageDto })
  async list(@Query() query: EditorialListQueryDto): Promise<EditorialPageDto> {
    const page = await this.service.list(query, query.limit ?? 20);
    return {
      items: page.items.map((i) => ({
        id: i.recipeId,
        title: i.title,
        group: i.group,
        latestVersion: i.latestVersion,
        latestStatus: i.latestStatus,
        publishedVersion: i.publishedVersion,
      })),
      nextCursor: page.nextCursor,
    };
  }
  @Post()
  @ApiOperation({
    summary: 'Cargar manualmente una receta de catálogo',
    description: 'Crea la versión 1 en borrador. Auditado.',
  })
  @ApiCreatedResponse({ type: EditorialRecipeDto })
  async create(
    @CurrentMember() member: Member,
    @Body() body: EditorialRecipeInputDto,
  ): Promise<EditorialRecipeDto> {
    const { imageId, ...input } = body;
    return toEditorialDto(
      await this.service.create(
        member.id,
        toRecipeInput(input),
        imageId ?? null,
      ),
    );
  }
  @Get(':id')
  @ApiOkResponse({ type: EditorialRecipeDto })
  async get(@Param('id', uuid) id: string): Promise<EditorialRecipeDto> {
    return toEditorialDto(await this.service.detail(id));
  }
  @Post(':id/versions')
  @ApiOperation({
    summary: 'Editar creando un borrador nuevo',
    description:
      'Las versiones existentes no cambian. La versión en curso queda archivada como reemplazada. 409 VERSION_CONFLICT si expectedVersion no es la última.',
  })
  @ApiCreatedResponse({ type: EditorialRecipeDto })
  async addDraft(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Body() body: NewDraftDto,
  ): Promise<EditorialRecipeDto> {
    const { imageId, expectedVersion, ...input } = body;
    return toEditorialDto(
      await this.service.addDraft(
        member.id,
        id,
        expectedVersion,
        toRecipeInput(input),
        imageId ?? null,
      ),
    );
  }
  @Post(':id/versions/:version/transitions')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Enviar, aprobar, rechazar, publicar o archivar una versión',
    description:
      'Aprobar y publicar exigen evidencia completa (422 RECIPE_INCOMPLETE). Publicar archiva la publicada anterior. 409 STATUS_CONFLICT si el estado cambió. Auditado.',
  })
  @ApiOkResponse({ type: EditorialRecipeDto })
  async transition(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Param('version', ParseIntPipe) version: number,
    @Body() body: TransitionDto,
  ): Promise<EditorialRecipeDto> {
    return toEditorialDto(
      await this.service.transition(
        member.id,
        id,
        version,
        body.action,
        body.reason ?? null,
      ),
    );
  }
}

@ApiTags('Administración')
@ApiBearerAuth()
@AdminOnly()
@Controller('admin/recipe-images')
export class AdminRecipeImagesController {
  constructor(
    @Inject(EditorialService) private readonly service: EditorialService,
  ) {}
  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: IMAGE_LIMITS.inputBytes, files: 1, fields: 4 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'license', 'credit'],
      properties: {
        file: { type: 'string', format: 'binary' },
        license: { type: 'string', enum: [...IMAGE_LICENSES] },
        credit: { type: 'string', maxLength: 200 },
      },
    },
  })
  @ApiOperation({
    summary: 'Subir una imagen editorial',
    description:
      'Valida el tipo real (JPEG, PNG o WebP), 400 a 6000 px por lado y hasta 5 MB. Se guarda re-codificada en WebP sin metadatos. Auditado.',
  })
  @ApiCreatedResponse({ type: RecipeImageDto })
  async upload(
    @CurrentMember() member: Member,
    @UploadedFile() file: { buffer: Buffer } | undefined,
    @Body() body: UploadImageDto,
  ): Promise<RecipeImageDto> {
    if (!file)
      throw new RuleViolation(
        'IMAGE_REQUIRED',
        'Adjuntá un archivo de imagen.',
      );
    return toImageDto(
      await this.service.uploadImage(
        member.id,
        file.buffer,
        body.license,
        body.credit,
      ),
    );
  }
}

@ApiTags('Recetas')
@ApiBearerAuth()
@Controller('recipe-images')
export class RecipeImagesController {
  constructor(
    @Inject(EditorialService) private readonly service: EditorialService,
  ) {}
  @Get(':id')
  @ApiOperation({
    summary: 'Descargar la imagen de una versión publicada',
    description: 'Administración accede también a borradores.',
  })
  @ApiProduces('image/webp')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async get(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const { record, bytes } = await this.service.image(id, member.role);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return new StreamableFile(bytes, {
      type: record.contentType,
      length: bytes.length,
    });
  }
}
