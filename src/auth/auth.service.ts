import { Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { User } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { hashPassword, randomToken, sha256Hex, verifyPassword } from '../common/utils/crypto';
import { APP_CONFIG, AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import { TokenResponseDto } from './dto/login.dto';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: string;
}

/**
 * Token lifecycle
 * - Access token: JWT (HS256), 15 min by default, sent as "Authorization: Bearer". Not stored server-side.
 * - Refresh token: 256-bit random opaque string, stored only as SHA-256. Single use: each refresh
 *   revokes it and issues a new one in the same "family". Presenting an already-rotated token means
 *   it was stolen or replayed -> the whole family is revoked (the user must log in again).
 * - Logout revokes the refresh token family.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private dummyHash?: Promise<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async login(email: string, password: string): Promise<TokenResponseDto> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    // Always run one argon2 verification so response time does not reveal whether the email exists.
    this.dummyHash ??= hashPassword(randomToken(16));
    const ok = await verifyPassword(user?.passwordHash ?? (await this.dummyHash), password);
    if (!user || !ok || !user.isActive) {
      this.logger.warn({ event: 'login_failed', userId: user?.id }, 'Login failed');
      throw new UnauthorizedException('Invalid email or password');
    }
    this.logger.log({ event: 'login', userId: user.id }, 'User logged in');
    return this.issueTokens(user, randomUUID());
  }

  async refresh(refreshToken: string): Promise<TokenResponseDto> {
    const tokenHash = sha256Hex(refreshToken);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash }, include: { user: true } });
    if (!stored) throw new UnauthorizedException('Invalid refresh token');

    if (stored.revokedAt) {
      await this.revokeFamily(stored.familyId);
      this.logger.warn({ event: 'refresh_token_reuse', userId: stored.userId }, 'Rotated refresh token reused; family revoked');
      throw new UnauthorizedException('Refresh token was already used; please log in again');
    }
    if (stored.expiresAt <= new Date() || !stored.user.isActive) {
      throw new UnauthorizedException('Refresh token expired');
    }

    // Revoke-then-issue atomically; updateMany with revokedAt=null makes two concurrent refreshes
    // with the same token safe (only one wins, the other is treated as reuse).
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (count === 0) throw new UnauthorizedException('Refresh token was already used; please log in again');
      const newId = randomUUID();
      const tokens = await this.issueTokens(stored.user, stored.familyId, tx, newId);
      await tx.refreshToken.update({ where: { id: stored.id }, data: { replacedBy: newId } });
      return tokens;
    });
  }

  async logout(refreshToken: string): Promise<void> {
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha256Hex(refreshToken) } });
    if (stored) await this.revokeFamily(stored.familyId);
  }

  private async revokeFamily(familyId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issueTokens(
    user: User,
    familyId: string,
    tx: Pick<PrismaService, 'refreshToken'> = this.prisma,
    refreshId: string = randomUUID(),
  ): Promise<TokenResponseDto> {
    const payload: AccessTokenPayload = { sub: user.id, email: user.email, role: user.role };
    const accessToken = await this.jwt.signAsync(payload);
    const refreshToken = randomToken(32);
    const refreshExpiresAt = new Date(Date.now() + this.config.auth.refreshTokenTtlDays * 86_400_000);
    await tx.refreshToken.create({
      data: { id: refreshId, userId: user.id, familyId, tokenHash: sha256Hex(refreshToken), expiresAt: refreshExpiresAt },
    });
    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: this.config.auth.jwtAccessTtlSeconds,
      refreshToken,
      refreshExpiresAt: refreshExpiresAt.toISOString(),
    };
  }
}
