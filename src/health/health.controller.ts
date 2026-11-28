import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/presentation/identity.js';
export const PROBE = Symbol('database readiness');
class HealthDto {
  @ApiProperty({ type: String, enum: ['ok'] }) status!: 'ok';
}

@Public()
@ApiTags('Salud')
@Controller('health')
export class HealthController {
  constructor(@Inject(PROBE) private readonly probe: () => Promise<void>) {}
  @Get('live')
  @ApiOkResponse({ type: HealthDto })
  live(): HealthDto {
    return { status: 'ok' };
  }
  @Get('ready')
  @ApiOkResponse({ type: HealthDto })
  async ready(): Promise<HealthDto> {
    try {
      await this.probe();
    } catch {
      throw new ServiceUnavailableException();
    }
    return { status: 'ok' };
  }
}
