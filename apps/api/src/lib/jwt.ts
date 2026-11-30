import { SignJWT, jwtVerify } from 'jose';
import type { WorkspaceRole } from '@teamdesk/shared';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  displayName: string;
  workspaceId: string;
  role: WorkspaceRole;
  tokenVersion: number;
  exp?: number;
}

const ISSUER = 'teamdesk-api';
const AUDIENCE = 'teamdesk-web';

function secretBytes(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

export async function signAccessToken(payload: AccessTokenPayload, secret: string): Promise<string> {
  return new SignJWT({
    email: payload.email,
    displayName: payload.displayName,
    workspaceId: payload.workspaceId,
    role: payload.role,
    tokenVersion: payload.tokenVersion
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(payload.sub)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(secretBytes(secret));
}

export async function verifyAccessToken(token: string, secret: string): Promise<AccessTokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, secretBytes(secret), {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ['HS256']
    });
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.email !== 'string' ||
      typeof payload.displayName !== 'string' ||
      typeof payload.workspaceId !== 'string' ||
      (payload.role !== 'admin' && payload.role !== 'member' && payload.role !== 'viewer') ||
      typeof payload.tokenVersion !== 'number' ||
      !Number.isInteger(payload.tokenVersion) ||
      payload.tokenVersion < 1
    ) {
      return null;
    }
    return {
      sub: payload.sub,
      email: payload.email,
      displayName: payload.displayName,
      workspaceId: payload.workspaceId,
      role: payload.role,
      tokenVersion: payload.tokenVersion,
      exp: typeof payload.exp === 'number' ? payload.exp : undefined
    };
  } catch {
    return null;
  }
}
