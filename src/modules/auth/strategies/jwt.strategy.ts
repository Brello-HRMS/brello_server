import { Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { JwtPayload } from '../interfaces/jwt-payload.interface';
import { SessionRepository } from '../repositories/session.repository';

/**
 * JWT Strategy
 *
 * Implements Passport JWT strategy for access token validation.
 * This strategy is used to protect routes that require authentication.
 *
 * Design Pattern: Strategy Pattern
 * - Encapsulates the JWT validation algorithm
 * - Can be easily swapped for different authentication strategies
 *
 * How it works:
 * 1. Extracts JWT from Authorization header (Bearer token)
 * 2. Validates JWT signature using secret key
 * 3. Validates expiration
 * 4. Returns payload if valid, throws UnauthorizedException if invalid
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private configService: ConfigService,
    @Optional() private readonly sessionRepository?: SessionRepository,
  ) {
    const secret = configService.get<string>('auth.JWT_SECRET');
    if (!secret && process.env.NODE_ENV === 'production') {
      throw new Error('auth.JWT_SECRET must be configured in production');
    }
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: secret || 'default-secret',
    });
  }

  /**
   * Validate JWT payload
   *
   * This method is called automatically by Passport after JWT is verified.
   * The payload is attached to the request object as req.user
   *
   * @param payload - Decoded JWT payload
   * @returns Payload to be attached to request
   */
  async validate(payload: JwtPayload): Promise<JwtPayload> {
    if (!payload.userId || !payload.sessionId) {
      throw new UnauthorizedException('Invalid token payload');
    }

    if (this.sessionRepository) {
      const session = await this.sessionRepository.findById(payload.sessionId);
      if (
        !session ||
        session.logout_time ||
        (session.expires_at && new Date() > new Date(session.expires_at))
      ) {
        throw new UnauthorizedException(
          'Session is expired or has been logged out',
        );
      }
    }

    return payload;
  }
}
