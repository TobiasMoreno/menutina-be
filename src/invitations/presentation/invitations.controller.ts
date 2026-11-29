import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  AdminOnly,
  CurrentIdentity,
  CurrentMember,
  IdentityOnly,
} from '../../auth/presentation/identity.js';
import type {
  Identity,
  Member,
  Role,
} from '../../auth/application/identity.js';
import {
  InvitationsService,
  type InvitationView,
} from '../application/invitations.service.js';
import { MAX_INVITATION_DAYS } from '../domain/invitation.js';

const roles = ['USER', 'ADMIN'] as const;
const statuses = ['PENDING', 'EXPIRED', 'REVOKED', 'CONSUMED'] as const;

export class MemberDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ enum: roles, enumName: 'Role' }) role!: Role;
}
class InvitationDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'email' }) email!: string;
  @ApiProperty({ enum: roles, enumName: 'Role' }) role!: Role;
  @ApiProperty({ enum: statuses, enumName: 'InvitationStatus' })
  status!: (typeof statuses)[number];
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  consumedAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  revokedAt!: string | null;
}
class InvitationPageDto {
  @ApiProperty({ type: [InvitationDto] }) items!: InvitationDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Cursor opaco de la página siguiente.',
  })
  nextCursor!: string | null;
}
class CreateInvitationDto {
  @ApiProperty({ type: String, format: 'email', maxLength: 320 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsEmail()
  @MaxLength(320)
  email!: string;
  @ApiPropertyOptional({ enum: roles, enumName: 'Role', default: 'USER' })
  @IsOptional()
  @IsIn(roles)
  role?: Role;
  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: MAX_INVITATION_DAYS,
    default: 14,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_INVITATION_DAYS)
  expiresInDays?: number;
}
class ListQueryDto {
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
  @ApiPropertyOptional({ type: String, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}
function toDto(view: InvitationView): InvitationDto {
  return {
    id: view.id,
    email: view.email,
    role: view.role,
    status: view.status,
    createdAt: view.createdAt.toISOString(),
    expiresAt: view.expiresAt.toISOString(),
    consumedAt: view.consumedAt?.toISOString() ?? null,
    revokedAt: view.revokedAt?.toISOString() ?? null,
  };
}

@ApiTags('Acceso')
@ApiBearerAuth()
@Controller('admission')
export class AdmissionController {
  constructor(
    @Inject(InvitationsService) private readonly service: InvitationsService,
  ) {}
  @Post()
  @HttpCode(200)
  @IdentityOnly()
  @ApiOperation({
    summary: 'Admitir la identidad Google con su invitación vigente',
    description:
      'Idempotente. Verifica el email de Google en Supabase Auth, consume la invitación en una transacción y devuelve el rol local.',
  })
  @ApiOkResponse({ type: MemberDto })
  admit(@CurrentIdentity() identity: Identity): Promise<MemberDto> {
    return this.service.admit(identity.subject);
  }
}

@ApiTags('Administración')
@ApiBearerAuth()
@AdminOnly()
@Controller('admin/invitations')
export class AdminInvitationsController {
  constructor(
    @Inject(InvitationsService) private readonly service: InvitationsService,
  ) {}
  @Get()
  @ApiOkResponse({ type: InvitationPageDto })
  async list(@Query() query: ListQueryDto): Promise<InvitationPageDto> {
    const page = await this.service.list(query.limit ?? 20, query.cursor);
    return { items: page.items.map(toDto), nextCursor: page.nextCursor };
  }
  @Post()
  @ApiCreatedResponse({ type: InvitationDto })
  async create(
    @CurrentMember() member: Member,
    @Body() body: CreateInvitationDto,
  ): Promise<InvitationDto> {
    return toDto(
      await this.service.create(member.id, {
        email: body.email,
        role: body.role ?? 'USER',
        expiresInDays: body.expiresInDays ?? 14,
      }),
    );
  }
  @Post(':id/revoke')
  @HttpCode(200)
  @ApiOkResponse({ type: InvitationDto })
  async revoke(
    @CurrentMember() member: Member,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<InvitationDto> {
    return toDto(await this.service.revoke(member.id, id));
  }
}
