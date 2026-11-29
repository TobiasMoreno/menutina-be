import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Inject,
  Patch,
  Res,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { Equals, IsString, MaxLength } from 'class-validator';
import type { Response } from 'express';
import {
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
  AccountService,
  type DeletionStatus,
  type Profile,
} from '../application/account.service.js';

class ProfileDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['USER', 'ADMIN'], enumName: 'Role' }) role!: Role;
  @ApiProperty({ type: String, example: 'America/Argentina/Cordoba' })
  timeZone!: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: Boolean }) onboardingCompleted!: boolean;
  @ApiProperty({ type: Boolean }) hasNutritionGoals!: boolean;
}
class UpdateProfileDto {
  @ApiProperty({ type: String, maxLength: 64, description: 'Zona IANA.' })
  @IsString()
  @MaxLength(64)
  timeZone!: string;
}
class DeleteAccountDto {
  @ApiProperty({
    type: String,
    enum: ['ELIMINAR'],
    description: 'Confirmación explícita.',
  })
  @Equals('ELIMINAR')
  confirm!: 'ELIMINAR';
}
class DeletionDto {
  @ApiProperty({ enum: ['COMPLETED', 'PENDING'], enumName: 'DeletionStatus' })
  status!: DeletionStatus;
}
const toDto = (p: Profile): ProfileDto => ({
  ...p,
  createdAt: p.createdAt.toISOString(),
});

@ApiTags('Cuenta')
@ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(
    @Inject(AccountService) private readonly service: AccountService,
  ) {}
  @Get()
  @ApiOkResponse({ type: ProfileDto })
  async profile(@CurrentMember() member: Member): Promise<ProfileDto> {
    return toDto(await this.service.profile(member.id));
  }
  @Patch()
  @ApiOkResponse({ type: ProfileDto })
  async update(
    @CurrentMember() member: Member,
    @Body() body: UpdateProfileDto,
  ): Promise<ProfileDto> {
    return toDto(await this.service.updateTimeZone(member.id, body.timeZone));
  }
  @Get('export')
  @Header('Content-Disposition', 'attachment; filename="menutina-datos.json"')
  @ApiProduces('application/json')
  @ApiOperation({ summary: 'Descargar todos mis datos personales' })
  @ApiOkResponse({
    description: 'Documento JSON con los datos del titular.',
    schema: { type: 'object', additionalProperties: true },
  })
  exportData(@CurrentMember() member: Member) {
    return this.service.exportData(member.id);
  }
  @Delete()
  @IdentityOnly()
  @ApiOperation({
    summary: 'Eliminar mi cuenta y mis datos',
    description:
      'Exige ingreso con Google en los últimos 10 minutos. Bloquea el acceso de inmediato; si Auth no responde devuelve 202 y la purga se reintenta.',
  })
  @ApiOkResponse({ type: DeletionDto, description: 'Eliminación completa.' })
  @ApiAcceptedResponse({
    type: DeletionDto,
    description: 'Datos eliminados; purga de identidad pendiente.',
  })
  async remove(
    @CurrentIdentity() identity: Identity,
    @Body() _body: DeleteAccountDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DeletionDto> {
    const status = await this.service.delete(identity);
    res.status(status === 'COMPLETED' ? 200 : 202);
    return { status };
  }
}
