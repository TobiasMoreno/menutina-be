import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import type { Response } from 'express';
import { CurrentMember } from '../../auth/presentation/identity.js';
import type { Member } from '../../auth/application/identity.js';
import {
  FOOD_STATES,
  type FoodState,
} from '../../ingredients/domain/composition.js';
import {
  UNIT_KINDS,
  type ShoppingView,
  type UnitKind,
} from '../domain/projection.js';
import { formatAmount, renderText } from '../domain/render.js';
import { renderPdf } from '../infrastructure/pdf.js';
import {
  ShoppingService,
  type ShoppingList,
} from '../application/shopping.service.js';

class ShoppingQueryDto {
  @ApiPropertyOptional({
    enum: ['week', 'month', 'plan'],
    default: 'week',
    description:
      'Semana del menú, mes calendario o menú completo. Los perecederos se separan por semana.',
  })
  @IsOptional()
  @IsIn(['week', 'month', 'plan'])
  period?: ShoppingView['period'];
  @ApiPropertyOptional({ type: String, example: '2027-03' })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month?: string;
  @ApiPropertyOptional({
    type: String,
    description: 'Código del rubro de compra.',
  })
  @IsOptional()
  @Matches(/^[a-z0-9_]{1,32}$/)
  category?: string;
  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: 4,
    default: 0,
    description: 'Semana del menú, desde 0.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(4)
  week?: number;
  @ApiPropertyOptional({ enum: ['pending', 'all'], default: 'pending' })
  @IsOptional()
  @IsIn(['pending', 'all'])
  show?: 'pending' | 'all';
}
class PurchaseEntryDto {
  @ApiProperty({ type: String, maxLength: 64 })
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  @MaxLength(64)
  ingredientId!: string;
  @ApiProperty({ enum: UNIT_KINDS, enumName: 'PurchaseUnit' })
  @IsIn(UNIT_KINDS)
  unit!: UnitKind;
  @ApiProperty({ enum: FOOD_STATES, enumName: 'FoodState' })
  @IsIn(FOOD_STATES)
  state!: FoodState;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Semana del menú; null reparte una cantidad consolidada en orden cronológico.',
  })
  @ValidateIf((o: PurchaseEntryDto) => o.week !== null)
  @IsInt()
  @Min(0)
  @Max(4)
  week!: number | null;
  @ApiPropertyOptional({
    type: String,
    description: 'Limita la marca al mes calendario de esta vista.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month?: string;
  @ApiPropertyOptional({
    type: String,
    description: 'Total comprado que vio la persona antes de editar.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @Matches(/^\d{1,12}(\.\d{1,6})?$/)
  expectedPurchased?: string;
  @ApiProperty({
    type: String,
    example: '1000',
    description:
      'Cantidad comprada total en g, ml o unidades (decimal como texto). 0 la borra.',
  })
  @Matches(/^\d{1,10}(\.\d{1,6})?$/)
  purchased!: string;
}
class SetPurchasesDto {
  @ApiPropertyOptional({ type: Number, minimum: 1 })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  expectedRevision?: number;
  @ApiProperty({ type: [PurchaseEntryDto], minItems: 1, maxItems: 100 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PurchaseEntryDto)
  entries!: PurchaseEntryDto[];
}
class ShoppingRowDto {
  @ApiProperty({ type: String }) ingredientId!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ enum: UNIT_KINDS, enumName: 'PurchaseUnit' })
  unit!: UnitKind;
  @ApiProperty({ enum: FOOD_STATES, enumName: 'FoodState' }) state!: FoodState;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Semana; null si la fila consolida varias.',
  })
  week!: number | null;
  @ApiProperty({ type: Boolean }) perishable!: boolean;
  @ApiProperty({
    type: Boolean,
    description:
      'Masa sin fracción comestible documentada: es la porción comestible, sin desperdicio.',
  })
  ediblePortionOnly!: boolean;
  @ApiProperty({ type: String, description: 'Requerido en g, ml o unidades.' })
  required!: string;
  @ApiProperty({ type: String }) purchased!: string;
  @ApiProperty({
    type: String,
    description:
      'Suma de max(0, requerido − comprado) en los tramos de semana y mes seleccionados.',
  })
  pending!: string;
  @ApiProperty({
    type: String,
    description: 'Requerido con unidad y coma decimal.',
  })
  requiredText!: string;
  @ApiProperty({ type: String }) purchasedText!: string;
  @ApiProperty({ type: String }) pendingText!: string;
}
class ShoppingSectionDto {
  @ApiProperty({ type: String }) category!: string;
  @ApiProperty({ type: String }) label!: string;
  @ApiProperty({ type: [ShoppingRowDto] }) rows!: ShoppingRowDto[];
}
class ShoppingWeekDto {
  @ApiProperty({ type: Number }) index!: number;
  @ApiProperty({ type: String, format: 'date' }) from!: string;
  @ApiProperty({ type: String, format: 'date' }) to!: string;
}
class ShoppingCategoryDto {
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: String }) label!: string;
}
export class ShoppingListDto {
  @ApiProperty({ type: [ShoppingCategoryDto] })
  categories!: ShoppingCategoryDto[];
  @ApiProperty({ type: Number }) planRevision!: number;
  @ApiProperty({ type: [String] }) months!: string[];
  @ApiProperty({ type: String, nullable: true }) month!: string | null;
  @ApiProperty({ type: String, format: 'uuid' }) planId!: string;
  @ApiProperty({ enum: ['PROPOSED', 'ACTIVE', 'ARCHIVED'] })
  planStatus!: string;
  @ApiProperty({ enum: ['week', 'month', 'plan'] })
  period!: ShoppingView['period'];
  @ApiProperty({ type: Number, nullable: true }) week!: number | null;
  @ApiProperty({ enum: ['pending', 'all'] }) show!: 'pending' | 'all';
  @ApiProperty({ type: [ShoppingWeekDto] }) weeks!: ShoppingWeekDto[];
  @ApiProperty({ type: String }) title!: string;
  @ApiProperty({ type: String }) subtitle!: string;
  @ApiProperty({
    type: [ShoppingSectionDto],
    description:
      'Por rubro. Con show=pending no se incluyen filas ya compradas por completo.',
  })
  sections!: ShoppingSectionDto[];
}

export function toShoppingListDto(list: ShoppingList): ShoppingListDto {
  const sections: ShoppingSectionDto[] = [];
  for (const row of list.rows) {
    if (list.show === 'pending' && !row.pending.isPositive()) continue;
    const dto: ShoppingRowDto = {
      ingredientId: row.ingredientId,
      name: row.name,
      unit: row.unit,
      state: row.state,
      week: row.week,
      perishable: row.perishable,
      ediblePortionOnly: row.ediblePortionOnly,
      required: row.required.toDecimal(6),
      purchased: row.purchased.toDecimal(6),
      pending: row.pending.toDecimal(6),
      requiredText: formatAmount(row.unit, row.required),
      purchasedText: formatAmount(row.unit, row.purchased),
      pendingText: formatAmount(row.unit, row.pending),
    };
    const last = sections.at(-1);
    if (last?.category === row.category) last.rows.push(dto);
    else
      sections.push({
        category: row.category,
        label: row.categoryLabel,
        rows: [dto],
      });
  }
  return {
    planId: list.plan.id,
    planRevision: list.plan.revision,
    months: list.months,
    categories: list.categories,
    month: list.view.period === 'month' ? list.view.month : null,
    planStatus: list.plan.status,
    period: list.view.period,
    week: list.view.period === 'week' ? list.view.week : null,
    show: list.show,
    weeks: list.weeks,
    title: list.title,
    subtitle: list.subtitle,
    sections,
  };
}
const uuid = new ParseUUIDPipe();
const query = (q: ShoppingQueryDto) => ({
  period: q.period ?? 'week',
  week: q.week,
  month: q.month,
  category: q.category,
  show: q.show ?? 'pending',
});

@ApiTags('Compras')
@ApiBearerAuth()
@Controller('meal-plans/:id')
export class ShoppingController {
  constructor(
    @Inject(ShoppingService) private readonly service: ShoppingService,
  ) {}

  @Get('shopping-list')
  @ApiOperation({
    summary: 'Lista de compras proyectada desde las comidas que computan',
    description:
      'Suma por alimento, unidad de compra y estado; nunca mezcla unidades ni estados. Fuera de casa, eliminadas e incompatibles no suman.',
  })
  @ApiOkResponse({ type: ShoppingListDto })
  async list(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Query() q: ShoppingQueryDto,
  ): Promise<ShoppingListDto> {
    return toShoppingListDto(await this.service.list(member.id, id, query(q)));
  }

  @Get('shopping-list/text')
  @ApiOperation({
    summary: 'Texto para compartir por WhatsApp, desde la misma proyección',
  })
  @ApiProduces('text/plain')
  @ApiOkResponse({ schema: { type: 'string' } })
  async text(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Query() q: ShoppingQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const list = await this.service.list(member.id, id, query(q));
    res.type('text/plain; charset=utf-8');
    return renderText(this.service.renderable(list));
  }

  @Get('shopping-list/pdf')
  @ApiOperation({
    summary: 'PDF de la lista, con las mismas categorías y cantidades (AC-015)',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async pdf(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Query() q: ShoppingQueryDto,
  ): Promise<StreamableFile> {
    const list = await this.service.list(member.id, id, query(q));
    const bytes = renderPdf(this.service.renderable(list));
    return new StreamableFile(bytes, {
      type: 'application/pdf',
      disposition: 'attachment; filename="lista-de-compras.pdf"',
      length: bytes.length,
    });
  }

  @Put('purchases')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Registrar cantidades compradas',
    description:
      'Fija el total comprado por clave (no suma). Sin semana, reparte en orden cronológico. Sólo el menú activo (422 PLAN_NOT_ACTIVE).',
  })
  @ApiNoContentResponse()
  async purchases(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Body() body: SetPurchasesDto,
  ): Promise<void> {
    await this.service.setPurchased(
      member.id,
      id,
      body.entries,
      body.expectedRevision,
    );
  }
}
