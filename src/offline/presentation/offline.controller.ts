import { Controller, Get, Header, Inject } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentMember } from '../../auth/presentation/identity.js';
import type { Member } from '../../auth/application/identity.js';
import {
  FOOD_STATES,
  UNITS,
  type FoodState,
  type Unit,
} from '../../ingredients/domain/composition.js';
import {
  ITEM_STATUSES,
  type ItemStatus,
} from '../../planning/domain/editing.js';
import { SLOTS } from '../../planning/domain/generator.js';
import {
  ShoppingListDto,
  toShoppingListDto,
} from '../../shopping/presentation/shopping.controller.js';
import { OfflineService } from '../application/offline.service.js';

class OfflineItemDto {
  @ApiProperty({ type: String, format: 'date' }) date!: string;
  @ApiProperty({ enum: SLOTS, enumName: 'MealSlot' })
  slot!: (typeof SLOTS)[number];
  @ApiProperty({ enum: ITEM_STATUSES, enumName: 'MealItemStatus' })
  status!: ItemStatus;
  @ApiProperty({ type: Number, nullable: true }) servings!: number | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  versionId!: string | null;
  @ApiProperty({ type: String, nullable: true }) title!: string | null;
  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: 'Compatibilidad al descargar. Sin conexión no se revalida.',
  })
  compatible!: boolean | null;
}
class OfflinePlanDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'date' }) startDate!: string;
  @ApiProperty({ type: Number }) days!: number;
  @ApiProperty({ type: Number }) people!: number;
  @ApiProperty({ type: Number }) revision!: number;
  @ApiProperty({ type: Boolean }) restrictionsOutdated!: boolean;
  @ApiProperty({ type: [OfflineItemDto] }) items!: OfflineItemDto[];
}
class OfflineLineDto {
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String, example: '250' }) quantity!: string;
  @ApiProperty({ enum: UNITS, enumName: 'MeasureUnit' }) unit!: Unit;
  @ApiProperty({ enum: FOOD_STATES, enumName: 'FoodState' })
  state!: FoodState;
}
class OfflineRecipeDto {
  @ApiProperty({ type: String, format: 'uuid' }) versionId!: string;
  @ApiProperty({ type: String }) title!: string;
  @ApiProperty({ type: Number }) servings!: number;
  @ApiProperty({ type: [OfflineLineDto] }) lines!: OfflineLineDto[];
  @ApiProperty({ type: [String] }) steps!: string[];
}
class OfflineSnapshotDto {
  @ApiProperty({ type: Number, enum: [1] }) format!: 1;
  @ApiProperty({ type: String, format: 'uuid' }) userId!: string;
  @ApiProperty({ type: String, format: 'date-time' }) downloadedAt!: string;
  @ApiProperty({ type: OfflinePlanDto }) plan!: OfflinePlanDto;
  @ApiProperty({
    type: ShoppingListDto,
    description: 'Menú completo con lo comprado y lo pendiente.',
  })
  shopping!: ShoppingListDto;
  @ApiProperty({ type: [OfflineRecipeDto] }) recipes!: OfflineRecipeDto[];
}

@ApiTags('Sin conexión')
@ApiBearerAuth()
@Controller('me/offline')
export class OfflineController {
  constructor(
    @Inject(OfflineService) private readonly service: OfflineService,
  ) {}
  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Descargar el menú activo para leerlo sin conexión',
    description:
      'Sólo lectura: turnos, lista de compras del menú completo y recetas usadas. No incluye preferencias, alergias ni metas. 404 NO_ACTIVE_PLAN sin menú activo.',
  })
  @ApiOkResponse({ type: OfflineSnapshotDto })
  async snapshot(@CurrentMember() member: Member): Promise<OfflineSnapshotDto> {
    const s = await this.service.snapshot(member.id);
    return {
      format: 1,
      userId: member.id,
      downloadedAt: s.downloadedAt.toISOString(),
      plan: {
        id: s.plan.id,
        startDate: s.plan.startDate,
        days: s.plan.days,
        people: s.plan.people,
        revision: s.plan.revision,
        restrictionsOutdated: s.plan.restrictionsOutdated,
        items: s.plan.items.map((i) => ({
          date: i.date,
          slot: i.slot,
          status: i.status,
          servings: i.servings,
          versionId: i.versionId,
          title: i.recipe?.title ?? null,
          compatible: i.compatible,
        })),
      },
      shopping: toShoppingListDto(s.shopping),
      recipes: s.recipes.map((r) => ({
        versionId: r.versionId,
        title: r.title,
        servings: r.servings,
        lines: r.lines.map((l) => ({
          name: l.name,
          quantity: l.quantity.toDecimal(6),
          unit: l.unit,
          state: l.state,
        })),
        steps: r.steps,
      })),
    };
  }
}
