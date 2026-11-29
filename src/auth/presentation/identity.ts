import {
  CanActivate,
  Controller,
  createParamDecorator,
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
import {
  MEMBERS,
  type Identity,
  type Member,
  type MemberDirectory,
} from '../application/identity.js';
import { AccessDenied } from '../../shared/errors.js';

export const VERIFY = Symbol('verify');
type Access = 'public' | 'identity' | 'member' | 'admin';
const ACCESS = 'access';
/** Sin token. */
export const Public = () => SetMetadata(ACCESS, 'public' satisfies Access);
/** Token válido sin exigir admisión: sesión, admisión y purga pendiente. */
export const IdentityOnly = () =>
  SetMetadata(ACCESS, 'identity' satisfies Access);
/** Rol administrador leído de la base. */
export const AdminOnly = () => SetMetadata(ACCESS, 'admin' satisfies Access);
export type AuthenticatedRequest = Request & {
  identity: Identity;
  member?: Member;
};
export const CurrentIdentity = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) =>
    ctx.switchToHttp().getRequest<AuthenticatedRequest>().identity,
);
export const CurrentMember = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) =>
    ctx.switchToHttp().getRequest<AuthenticatedRequest>().member as Member,
);

/** Por defecto toda ruta exige persona admitida. Los roles nunca provienen del cliente. */
@Injectable()
export class IdentityGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(VERIFY)
    private readonly verify: (token: string) => Promise<Identity>,
    @Inject(MEMBERS) private readonly members: MemberDirectory,
  ) {}
  async canActivate(context: ExecutionContext) {
    const access =
      this.reflector.getAllAndOverride<Access>(ACCESS, [
        context.getHandler(),
        context.getClass(),
      ]) ?? 'member';
    if (access === 'public') return true;
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = /^Bearer ([^\s]+)$/i.exec(
      req.headers.authorization ?? '',
    )?.[1];
    if (!token) throw new UnauthorizedException();
    try {
      req.identity = await this.verify(token);
    } catch (error) {
      if (error instanceof InvalidIdentity) throw new UnauthorizedException();
      throw new ServiceUnavailableException();
    }
    if (access === 'identity') return true;
    const member = await this.members.find(req.identity.subject);
    if (!member)
      throw new AccessDenied(
        'NOT_ADMITTED',
        'Tu cuenta todavía no tiene acceso a la beta.',
      );
    if (access === 'admin' && member.role !== 'ADMIN')
      throw new AccessDenied(
        'ADMIN_REQUIRED',
        'Esta operación es exclusiva de administración.',
      );
    req.member = member;
    return true;
  }
}

class SessionDto {
  @ApiProperty({ type: String, format: 'uuid' }) subject!: string;
}
@ApiTags('Identidad')
@ApiBearerAuth()
@IdentityOnly()
@Controller('session')
export class SessionController {
  @Get()
  @ApiOkResponse({ type: SessionDto })
  identity(@Req() request: AuthenticatedRequest): SessionDto {
    return { subject: request.identity.subject };
  }
}
