import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { parseCorsOrigins, type AppEnv } from '@foodrescue/config';
import {
  ERROR_CODES,
  type MembershipDto,
  type MembershipRole,
} from '@foodrescue/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { SignJWT, jwtVerify } from 'jose';
import type { DbClient } from '../db/client.js';
import { memberships, organisations, users } from '../db/schema/index.js';
import { AppError } from '../errors.js';

export const ACCESS_COOKIE_NAME = 'fr_access';
export const REFRESH_COOKIE_NAME = 'fr_refresh';
export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;

const COMMON_WEAK_PASSWORDS = new Set([
  'password123',
  'password1234',
  '1234567890',
  '123456789012',
  'qwerty12345',
  'admin12345',
  'letmein1234',
  'welcome1234',
  'foodrescue1',
]);

export interface AccessTokenClaims {
  sub: string;
  orgId: string;
  role: MembershipRole;
  tv: number;
}

export interface AuthContext {
  userId: string;
  email: string;
  fullName: string;
  phone: string | null;
  tokenVersion: number;
  activeOrganisationId: string;
  activeRole: MembershipRole;
  memberships: MembershipDto[];
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

export function assertStrongPassword(password: string): void {
  if (password.length < 10) {
    throw new AppError(
      422,
      ERROR_CODES.VALIDATION_ERROR,
      'Password must be at least 10 characters long.',
      { field: 'password' },
    );
  }
  if (COMMON_WEAK_PASSWORDS.has(password.toLowerCase())) {
    throw new AppError(
      422,
      ERROR_CODES.VALIDATION_ERROR,
      'Password is too common. Choose a stronger password.',
      { field: 'password' },
    );
  }
}

export async function hashPassword(password: string): Promise<string> {
  assertStrongPassword(password);
  return hash(password, {
    algorithm: 2, // Argon2id
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
  });
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

export async function signAccessToken(
  claims: AccessTokenClaims,
  secret: string,
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({
    orgId: claims.orgId,
    role: claims.role,
    tv: claims.tv,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TTL_SECONDS}s`)
    .sign(key);
}

export async function verifyAccessToken(
  token: string,
  secret: string,
): Promise<AccessTokenClaims> {
  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] });
  if (
    typeof payload.sub !== 'string' ||
    typeof payload.orgId !== 'string' ||
    typeof payload.role !== 'string' ||
    typeof payload.tv !== 'number'
  ) {
    throw new Error('Malformed JWT claims');
  }
  return {
    sub: payload.sub,
    orgId: payload.orgId,
    role: payload.role as MembershipRole,
    tv: payload.tv,
  };
}

export function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function generateInviteToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashInviteToken(token: string, secret: string): string {
  return createHmac('sha256', secret).update(`invite:${token}`).digest('hex');
}

export function verifyInviteToken(
  providedToken: string,
  expectedHash: string,
  secret: string,
): boolean {
  const actualBuf = Buffer.from(hashInviteToken(providedToken, secret), 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (actualBuf.length !== expectedBuf.length || actualBuf.length === 0) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function hashRefreshToken(token: string, secret: string): string {
  return createHmac('sha256', secret).update(token).digest('hex');
}

export function hashIp(ip: string | undefined, secret: string): string | null {
  if (!ip) return null;
  return createHmac('sha256', secret).update(ip).digest('hex');
}

export function setAuthCookies(
  reply: FastifyReply,
  env: AppEnv,
  tokens: { accessToken: string; refreshToken?: string },
): void {
  reply.setCookie(ACCESS_COOKIE_NAME, tokens.accessToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.COOKIE_SECURE,
    path: '/',
    maxAge: ACCESS_TTL_SECONDS,
  });

  if (tokens.refreshToken) {
    reply.setCookie(REFRESH_COOKIE_NAME, tokens.refreshToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.COOKIE_SECURE,
      path: '/api/v1/auth',
      maxAge: REFRESH_TTL_SECONDS,
    });
  }
}

export function clearAuthCookies(reply: FastifyReply, env: AppEnv): void {
  reply.clearCookie(ACCESS_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.COOKIE_SECURE,
    path: '/',
  });
  reply.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.COOKIE_SECURE,
    path: '/api/v1/auth',
  });
}

export async function loadActiveMemberships(
  db: DbClient,
  userId: string,
): Promise<MembershipDto[]> {
  const rows = await db
    .select({
      id: memberships.id,
      organisationId: memberships.organisationId,
      organisationName: organisations.name,
      organisationType: organisations.type,
      organisationStatus: organisations.status,
      role: memberships.role,
      status: memberships.status,
    })
    .from(memberships)
    .innerJoin(organisations, eq(memberships.organisationId, organisations.id))
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.status, 'active'),
        isNull(memberships.deletedAt),
        eq(organisations.status, 'active'),
        isNull(organisations.deletedAt),
      ),
    );

  return rows;
}

export function createCsrfOriginHook(env: AppEnv) {
  const allowedOrigins = new Set(
    parseCorsOrigins(env.CORS_ORIGINS)
      .filter((o) => o !== '*')
      .map((o) => {
        try {
          return new URL(o).origin;
        } catch {
          return o;
        }
      }),
  );
  const mutatingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

  return async function csrfOriginCheck(request: FastifyRequest): Promise<void> {
    if (!mutatingMethods.has(request.method)) {
      return;
    }
    const originHeader = request.headers.origin;
    const refererHeader = request.headers.referer;
    const secFetchSite = request.headers['sec-fetch-site'];
    const hasAuthCookie = Boolean(
      request.cookies?.[ACCESS_COOKIE_NAME] || request.cookies?.[REFRESH_COOKIE_NAME],
    );

    if (hasAuthCookie && secFetchSite === 'cross-site') {
      throw new AppError(
        403,
        ERROR_CODES.CSRF_ORIGIN_MISMATCH,
        'Cross-site mutating request blocked.',
      );
    }

    if (originHeader) {
      if (!allowedOrigins.has(originHeader)) {
        throw new AppError(
          403,
          ERROR_CODES.CSRF_ORIGIN_MISMATCH,
          'Request Origin is not in the allowed CORS origins list.',
        );
      }
      return;
    }

    if (refererHeader && (hasAuthCookie || env.NODE_ENV === 'production')) {
      try {
        const refererOrigin = new URL(refererHeader).origin;
        if (!allowedOrigins.has(refererOrigin)) {
          throw new AppError(
            403,
            ERROR_CODES.CSRF_ORIGIN_MISMATCH,
            'Request Referer origin is not in the allowed CORS origins list.',
          );
        }
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw new AppError(
          403,
          ERROR_CODES.CSRF_ORIGIN_MISMATCH,
          'Invalid Referer header on cookie-authenticated request.',
        );
      }
    }
  };
}

export async function resolveAuthFromRequest(
  request: FastifyRequest,
  db: DbClient,
  env: AppEnv,
): Promise<AuthContext | null> {
  const token = request.cookies?.[ACCESS_COOKIE_NAME];
  if (!token) {
    return null;
  }

  let claims: AccessTokenClaims;
  try {
    claims = await verifyAccessToken(token, env.JWT_ACCESS_SECRET);
  } catch {
    return null;
  }

  const [userRow] = await db
    .select({
      id: users.id,
      email: users.email,
      fullName: users.fullName,
      phone: users.phone,
      status: users.status,
      tokenVersion: users.tokenVersion,
    })
    .from(users)
    .where(and(eq(users.id, claims.sub), isNull(users.deletedAt)))
    .limit(1);

  if (!userRow || userRow.status !== 'active' || userRow.tokenVersion !== claims.tv) {
    return null;
  }

  const activeMemberships = await loadActiveMemberships(db, userRow.id);
  if (activeMemberships.length === 0) {
    return null;
  }

  const requestedOrgHeader = request.headers['x-organisation-id'];
  const requestedOrgId =
    typeof requestedOrgHeader === 'string' && requestedOrgHeader.trim().length > 0
      ? requestedOrgHeader.trim()
      : claims.orgId;

  const activeMembership =
    activeMemberships.find(
      (m) => m.organisationId === requestedOrgId && m.role === claims.role,
    ) ?? activeMemberships.find((m) => m.organisationId === requestedOrgId);

  if (!activeMembership) {
    if (typeof requestedOrgHeader === 'string' && requestedOrgHeader.trim().length > 0) {
      throw new AppError(
        404,
        ERROR_CODES.NOT_FOUND,
        'Organisation not found for current user.',
      );
    }
    return null;
  }

  return {
    userId: userRow.id,
    email: userRow.email,
    fullName: userRow.fullName,
    phone: userRow.phone,
    tokenVersion: userRow.tokenVersion,
    activeOrganisationId: activeMembership.organisationId,
    activeRole: activeMembership.role,
    memberships: activeMemberships,
  };
}

export function createAuthGuards(db: DbClient, env: AppEnv) {
  async function authenticate(request: FastifyRequest): Promise<void> {
    const auth = await resolveAuthFromRequest(request, db, env);
    if (!auth) {
      throw new AppError(401, ERROR_CODES.UNAUTHORIZED, 'Authentication required.');
    }
    request.auth = auth;
  }

  function requireRole(...allowedRoles: MembershipRole[]) {
    return async function roleGuard(request: FastifyRequest): Promise<void> {
      if (!request.auth) {
        throw new AppError(401, ERROR_CODES.UNAUTHORIZED, 'Authentication required.');
      }
      if (!allowedRoles.includes(request.auth.activeRole)) {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Insufficient role permissions for this action.',
        );
      }
    };
  }

  function requireOrgScope(paramName = 'organisationId') {
    return async function orgScopeGuard(request: FastifyRequest): Promise<void> {
      if (!request.auth) {
        throw new AppError(401, ERROR_CODES.UNAUTHORIZED, 'Authentication required.');
      }
      if (request.auth.activeRole === 'platform_admin') {
        return;
      }
      const params = request.params as Record<string, string | undefined>;
      const targetOrgId = params[paramName];
      if (!targetOrgId) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Organisation not found.');
      }
      const isMember = request.auth.memberships.some(
        (m) => m.organisationId === targetOrgId,
      );
      if (!isMember) {
        // Never leak whether a foreign organisation UUID exists.
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Organisation not found.');
      }
      if (request.auth.activeOrganisationId !== targetOrgId) {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Switch active organisation before accessing this resource.',
        );
      }
    };
  }

  return {
    authenticate,
    requireRole,
    requireOrgScope,
  };
}
