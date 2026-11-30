import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentMember } from '../../auth/presentation/identity.js';
import type { Member } from '../../auth/application/identity.js';
import { PlanningService } from '../application/planning.service.js';
import { PlansService } from '../application/plans.service.js';
import {
  ActivatePlanDto,
  AlternativeDto,
  CreatePlanDto,
  DuplicatePlanDto,
  ListPlansQueryDto,
  PatchItemDto,
  PlanDto,
  PlanItemDetailDto,
  PlanPageDto,
  SwapItemsDto,
  toPlanDto,
  toSummaryDto,
} from './plan.dto.js';

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,100}$/;
const uuid = new ParseUUIDPipe();
const idempotencyHeader = ApiHeader({
  name: 'Idempotency-Key',
  required: true,
  description: '8 a 100 caracteres [A-Za-z0-9_-].',
});
function requireKey(key: string | undefined): string {
  if (!key || !IDEMPOTENCY_KEY.test(key))
    throw new BadRequestException({ fields: ['Idempotency-Key'] });
  return key;
}

@ApiTags('Menús')
@ApiBearerAuth()
@Controller('meal-plans')
export class PlanningController {
  constructor(
    @Inject(PlanningService) private readonly planning: PlanningService,
    @Inject(PlansService) private readonly plans: PlansService,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Generar una propuesta de menú',
    description:
      'Aplica las restricciones antes de puntuar y nunca las relaja: los turnos sin receta apta quedan como UNFILLED con motivo. Idempotente por Idempotency-Key: la misma solicitud devuelve el plan previo; otra con la misma clave responde 409 IDEMPOTENCY_CONFLICT. 409 REVISION_CONFLICT si cambiaron las preferencias.',
  })
  @idempotencyHeader
  @ApiCreatedResponse({ type: PlanDto })
  async create(
    @CurrentMember() member: Member,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CreatePlanDto,
  ): Promise<PlanDto> {
    const id = await this.planning.generate(member.id, body, requireKey(key));
    return toPlanDto(await this.plans.get(member.id, id));
  }

  @Get()
  @ApiOperation({ summary: 'Historial de planes propios, del más reciente' })
  @ApiOkResponse({ type: PlanPageDto })
  async list(
    @CurrentMember() member: Member,
    @Query() query: ListPlansQueryDto,
  ): Promise<PlanPageDto> {
    const page = await this.plans.list(
      member.id,
      query.status,
      query.cursor,
      query.limit ?? 20,
    );
    return { items: page.items.map(toSummaryDto), nextCursor: page.nextCursor };
  }

  @Get('active')
  @ApiOperation({
    summary: 'Menú activo',
    description: '404 NO_ACTIVE_PLAN si todavía no hay uno.',
  })
  @ApiOkResponse({ type: PlanDto })
  async active(@CurrentMember() member: Member): Promise<PlanDto> {
    return toPlanDto(await this.plans.active(member.id));
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'Plan con compatibilidad evaluada contra las restricciones actuales',
  })
  @ApiOkResponse({ type: PlanDto })
  async get(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
  ): Promise<PlanDto> {
    return toPlanDto(await this.plans.get(member.id, id));
  }

  @Post(':id/activate')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Activar una propuesta y archivar el menú activo anterior',
    description:
      'Exige el ID del activo visto (409 ACTIVE_PLAN_CHANGED). 422 EMPTY_PLAN, INCOMPATIBLE_ITEMS, PARTIAL_CONFIRMATION_REQUIRED o PLAN_NOT_PROPOSED.',
  })
  @ApiOkResponse({ type: PlanDto })
  async activate(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Body() body: ActivatePlanDto,
  ): Promise<PlanDto> {
    return toPlanDto(
      await this.plans.activate(
        member.id,
        id,
        body.expectedActivePlanId,
        body.confirmPartial,
      ),
    );
  }

  @Post(':id/duplicate')
  @ApiOperation({
    summary: 'Copiar un plan desde otra fecha',
    description:
      'Crea una propuesta independiente revalidada con las restricciones actuales: lo incompatible queda UNFILLED con motivo INCOMPATIBLE. Idempotente por Idempotency-Key.',
  })
  @idempotencyHeader
  @ApiCreatedResponse({ type: PlanDto })
  async duplicate(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: DuplicatePlanDto,
  ): Promise<PlanDto> {
    const created = await this.planning.duplicate(
      member.id,
      id,
      body,
      requireKey(key),
    );
    return toPlanDto(await this.plans.get(member.id, created));
  }

  @Patch(':id/items/:itemId')
  @ApiOperation({
    summary:
      'Ajustar porciones, eliminar, comer afuera, restaurar o elegir receta',
    description:
      'Exige expectedRevision (409 PLAN_REVISION_CONFLICT). Una receta elegida o restaurada se valida contra las restricciones actuales (422 INCOMPATIBLE_RECIPE) y debe ser accesible (422 RECIPE_NOT_AVAILABLE). Un plan archivado no se edita (422 PLAN_NOT_EDITABLE).',
  })
  @ApiOkResponse({ type: PlanDto })
  async patchItem(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Param('itemId', uuid) itemId: string,
    @Body() body: PatchItemDto,
  ): Promise<PlanDto> {
    const { expectedRevision, ...patch } = body;
    return toPlanDto(
      await this.plans.patchItem(
        member.id,
        id,
        itemId,
        expectedRevision,
        patch,
      ),
    );
  }

  @Post(':id/swap')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Intercambiar dos turnos (también sirve para mover)',
  })
  @ApiOkResponse({ type: PlanDto })
  async swap(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Body() body: SwapItemsDto,
  ): Promise<PlanDto> {
    return toPlanDto(
      await this.plans.swap(member.id, id, body.expectedRevision, body.itemIds),
    );
  }

  @Get(':id/items/:itemId')
  @ApiOperation({
    summary: 'Cantidades escaladas a las porciones de la comida y su aporte',
  })
  @ApiOkResponse({ type: PlanItemDetailDto })
  async item(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Param('itemId', uuid) itemId: string,
  ): Promise<PlanItemDetailDto> {
    const detail = await this.plans.item(member.id, id, itemId);
    return {
      id: detail.item.id,
      status: detail.item.status,
      servings: detail.item.servings,
      lines: detail.lines.map((l) => ({
        ingredientId: l.ingredientId,
        name: l.name,
        quantity: l.quantity.toDecimal(6),
        unit: l.unit,
        state: l.state,
      })),
      nutrition: detail.nutrition
        ? Object.fromEntries(
            Object.entries(detail.nutrition).map(([k, v]) => [
              k,
              { total: v.total, perServing: v.perServing },
            ]),
          )
        : null,
    } as PlanItemDetailDto;
  }

  @Get(':id/items/:itemId/alternatives')
  @ApiOperation({
    summary:
      'Hasta tres recetas distintas, accesibles y compatibles para el turno',
  })
  @ApiOkResponse({ type: [AlternativeDto] })
  async alternatives(
    @CurrentMember() member: Member,
    @Param('id', uuid) id: string,
    @Param('itemId', uuid) itemId: string,
  ): Promise<AlternativeDto[]> {
    const round = (x: number) => Math.round(x * 10_000) / 10_000;
    return (await this.plans.alternatives(member.id, id, itemId)).map((a) => ({
      versionId: a.candidate.versionId,
      recipeId: a.candidate.recipeId,
      title: a.candidate.title,
      group: a.candidate.group,
      score: {
        taste: round(a.score.taste),
        nutrition: a.score.nutrition === null ? null : round(a.score.nutrition),
        shopping: round(a.score.shopping),
        total: round(a.score.total),
        deviations: a.score.deviations,
        unknown: a.score.unknown,
      },
    }));
  }
}
