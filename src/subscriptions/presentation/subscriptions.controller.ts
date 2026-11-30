import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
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
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { AdminOnly, CurrentMember } from '../../auth/presentation/identity.js';
import type { Member } from '../../auth/application/identity.js';
import { SubscriptionsService } from '../application/subscriptions.service.js';
import type {
  AssignmentRecord,
  Entitlements,
  PlanRecord,
  Resolution,
} from '../domain/entitlements.js';

const PLAN_CODE = /^[A-Z]{2,16}$/;
const sources = ['DEFAULT', 'SIMULATED', 'ADMIN'] as const;

class EntitlementsDto {
  @ApiProperty({ type: Number, description: 'Días máximos de un menú.' })
  maxPlanDays!: number;
  @ApiProperty({ type: Number, description: 'Recetas propias vigentes.' })
  maxPrivateRecipes!: number;
  @ApiProperty({ type: Boolean, description: 'Copiar un menú a otra fecha.' })
  planCopies!: boolean;
}
class CommercialPlanDto {
  @ApiProperty({ type: String, example: 'FREE' }) code!: string;
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: EntitlementsDto }) entitlements!: EntitlementsDto;
}
class BetaAccessDto {
  @ApiProperty({ type: Boolean }) active!: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  until!: string | null;
}
class SubscriptionDto {
  @ApiProperty({ type: CommercialPlanDto }) plan!: CommercialPlanDto;
  @ApiProperty({ enum: sources, enumName: 'SubscriptionSource' })
  source!: (typeof sources)[number];
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  since!: string | null;
  @ApiProperty({ type: BetaAccessDto }) beta!: BetaAccessDto;
  @ApiProperty({ enum: ['PLAN', 'BETA'] }) effectiveFrom!: 'PLAN' | 'BETA';
  @ApiProperty({
    type: EntitlementsDto,
    description: 'Lo que la cuenta puede hacer hoy, con la beta incluida.',
  })
  effective!: EntitlementsDto;
}
class SimulationDto extends SubscriptionDto {
  @ApiProperty({ type: Boolean }) changed!: boolean;
}
class SimulateDto {
  @ApiProperty({ type: String, example: 'PREMIUM', pattern: PLAN_CODE.source })
  @IsString()
  @Matches(PLAN_CODE)
  planCode!: string;
}
class AssignDto {
  @ApiProperty({
    type: String,
    nullable: true,
    pattern: PLAN_CODE.source,
    description: 'Plan público. null devuelve la cuenta a Free.',
  })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Matches(PLAN_CODE)
  planCode!: string | null;
}
class AssignmentDto {
  @ApiProperty({ type: String, format: 'uuid' }) userId!: string;
  @ApiProperty({ type: String }) planCode!: string;
  @ApiProperty({ type: Number }) planVersion!: number;
  @ApiProperty({ enum: ['SIMULATED', 'ADMIN'] })
  source!: 'SIMULATED' | 'ADMIN';
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  actorId!: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) startsAt!: string;
}
class AssignmentPageDto {
  @ApiProperty({ type: [AssignmentDto] }) items!: AssignmentDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
class AssignmentQueryDto {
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

const entitlements = (e: Entitlements): EntitlementsDto => ({ ...e });
const plan = (p: PlanRecord): CommercialPlanDto => ({
  code: p.code,
  version: p.version,
  name: p.name,
  entitlements: entitlements(p.entitlements),
});
const subscription = (r: Resolution): SubscriptionDto => ({
  plan: plan(r.plan),
  source: r.source,
  since: r.since?.toISOString() ?? null,
  beta: { active: r.beta.active, until: r.beta.until?.toISOString() ?? null },
  effectiveFrom: r.effectiveFrom,
  effective: entitlements(r.effective),
});
const assignment = (a: AssignmentRecord): AssignmentDto => ({
  ...a,
  startsAt: a.startsAt.toISOString(),
});

@ApiTags('Planes')
@ApiBearerAuth()
@Controller()
export class SubscriptionsController {
  constructor(
    @Inject(SubscriptionsService)
    private readonly service: SubscriptionsService,
  ) {}
  @Get('subscriptions/plans')
  @ApiOperation({ summary: 'Planes para comparar, en su versión vigente' })
  @ApiOkResponse({ type: [CommercialPlanDto] })
  async plans(): Promise<CommercialPlanDto[]> {
    return (await this.service.catalog()).map(plan);
  }
  @Get('me/subscription')
  @ApiOkResponse({ type: SubscriptionDto })
  async mine(@CurrentMember() member: Member): Promise<SubscriptionDto> {
    return subscription(await this.service.current(member.id));
  }
  @Post('me/subscription/simulate')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Simular un cambio de plan',
    description:
      'Sin cobro. Sólo planes públicos. Un plan asignado por administración devuelve 409 ASSIGNED_BY_ADMIN. Repetir el mismo plan no escribe.',
  })
  @ApiOkResponse({ type: SimulationDto })
  async simulate(
    @CurrentMember() member: Member,
    @Body() body: SimulateDto,
  ): Promise<SimulationDto> {
    const result = await this.service.simulate(member.id, body.planCode);
    return { ...subscription(result), changed: result.changed };
  }
}

@ApiTags('Administración')
@ApiBearerAuth()
@AdminOnly()
@Controller('admin/subscriptions')
export class AdminSubscriptionsController {
  constructor(
    @Inject(SubscriptionsService)
    private readonly service: SubscriptionsService,
  ) {}
  @Get()
  @ApiOperation({ summary: 'Asignaciones vigentes, de la más reciente' })
  @ApiOkResponse({ type: AssignmentPageDto })
  async list(@Query() query: AssignmentQueryDto): Promise<AssignmentPageDto> {
    const page = await this.service.list(query.limit ?? 20, query.cursor);
    return { items: page.items.map(assignment), nextCursor: page.nextCursor };
  }
  @Get(':userId')
  @ApiOkResponse({ type: SubscriptionDto })
  async get(
    @Param('userId', new ParseUUIDPipe()) userId: string,
  ): Promise<SubscriptionDto> {
    return subscription(await this.service.current(userId));
  }
  @Put(':userId')
  @ApiOperation({
    summary: 'Asignar un plan público o volver a Free',
    description: 'Auditado. No modifica roles ni invitaciones.',
  })
  @ApiOkResponse({ type: SimulationDto })
  async assign(
    @CurrentMember() member: Member,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() body: AssignDto,
  ): Promise<SimulationDto> {
    const result = await this.service.assign(member.id, userId, body.planCode);
    return { ...subscription(result), changed: result.changed };
  }
}
