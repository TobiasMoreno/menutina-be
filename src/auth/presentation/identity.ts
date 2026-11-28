import {
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Inject,
  Injectable,
  Req,
  ServiceUnavailableException,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { InvalidIdentity } from '../infrastructure/verify-token.js';

export const VERIFY = Symbol('verify');
export const Public = () => SetMetadata('public', true);
type IdentityRequest = Request & { subject: string };

@Injectable()
export class IdentityGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(VERIFY) private readonly verify: (token: string) => Promise<string>,
  ) {}
  async canActivate(context: ExecutionContext) {
    if (
      this.reflector.getAllAndOverride<boolean>('public', [
        context.getHandler(),
        context.getClass(),
      ])
    )
      return true;
    const req = context.switchToHttp().getRequest<IdentityRequest>();
    const token = /^Bearer ([^\s]+)$/i.exec(
      req.headers.authorization ?? '',
    )?.[1];
    if (!token) throw new UnauthorizedException();
    try {
      req.subject = await this.verify(token);
    } catch (error) {
      if (error instanceof InvalidIdentity) throw new UnauthorizedException();
      throw new ServiceUnavailableException();
    }
    return true;
  }
}

class SessionDto {
  @ApiProperty({ type: String, format: 'uuid' }) subject!: string;
}
@ApiTags('Identidad')
@ApiBearerAuth()
@Controller('session')
export class SessionController {
  @Get()
  @ApiOkResponse({ type: SessionDto })
  identity(@Req() request: IdentityRequest): SessionDto {
    return { subject: request.subject };
  }
}
