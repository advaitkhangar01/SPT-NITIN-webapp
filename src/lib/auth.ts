import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "./prisma";

export function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("JWT_SECRET environment variable is missing in production!");
    }
    return new TextEncoder().encode("shashikala-power-tech-dev-secret-key-32chars-min");
  }
  return new TextEncoder().encode(secret);
}

const COOKIE_NAME = "spt_session";

export interface SessionPayload {
  userId: string;
  username: string;
  name: string;
  role: string;
  mustChangePassword: boolean;
  sessionVersion: number;
}

export interface AuthenticatedUser {
  id: string;
  name: string;
  username: string;
  role: string;
  mustChangePassword: boolean;
  sessionVersion: number;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export async function createSessionToken(payload: SessionPayload): Promise<string> {
  const jwtSecret = getJwtSecret();
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(jwtSecret);
}

export async function verifySessionToken(token: string): Promise<SessionPayload | null> {
  try {
    const jwtSecret = getJwtSecret();
    const { payload } = await jwtVerify(token, jwtSecret);
    if (!payload || typeof payload.userId !== "string") {
      return null;
    }
    return payload as unknown as SessionPayload;
  } catch {
    return null;
  }
}

export async function getSession(): Promise<SessionPayload | null> {
  const cookieStore = cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  if (!token) return null;
  return verifySessionToken(token);
}

export function isHttpsRequest(req?: NextRequest | Request): boolean {
  if (process.env.COOKIE_SECURE === "true") return true;
  if (!req) return false;
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto === "https") return true;
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

export async function setSessionCookie(token: string, isHttps = false) {
  const cookieStore = cookies();
  cookieStore.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: isHttps || process.env.COOKIE_SECURE === "true",
    sameSite: "lax",
    path: "/",
    maxAge: 7 * 24 * 60 * 60, // 7 days
  });
}

export async function clearSessionCookie() {
  const cookieStore = cookies();
  cookieStore.delete(COOKIE_NAME);
}

/**
 * Validates the session JWT AND verifies against the authoritative database state
 * (user existence + sessionVersion match). Returns null if deleted or revoked.
 */
export async function getCurrentUser(): Promise<AuthenticatedUser | null> {
  const session = await getSession();
  if (!session?.userId) return null;

  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: {
      id: true,
      name: true,
      username: true,
      role: true,
      mustChangePassword: true,
      sessionVersion: true,
    },
  });

  if (!user) return null;

  // Reject tokens issued before password change, admin reset, or role change
  const tokenVersion = typeof session.sessionVersion === "number" ? session.sessionVersion : 1;
  if (user.sessionVersion !== tokenVersion) {
    return null;
  }

  return user;
}

/**
 * Authoritative API route guard. Always checks DB state, sessionVersion,
 * mustChangePassword, and role.
 */
export async function requireApiAuth(options?: {
  adminOnly?: boolean;
  allowMustChangePassword?: boolean;
  forbiddenMessage?: string;
}): Promise<{ user: AuthenticatedUser; errorResponse?: never } | { user?: never; errorResponse: NextResponse }> {
  const user = await getCurrentUser();
  if (!user) {
    return {
      errorResponse: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  if (!options?.allowMustChangePassword && user.mustChangePassword) {
    return {
      errorResponse: NextResponse.json(
        { error: "Password change required before accessing this endpoint" },
        { status: 403 }
      ),
    };
  }

  if (options?.adminOnly && user.role !== "ADMIN") {
    return {
      errorResponse: NextResponse.json(
        { error: options.forbiddenMessage || "Forbidden" },
        { status: 403 }
      ),
    };
  }

  return { user };
}

/**
 * Checks whether an authenticated user is authorized to modify or delete a record.
 * Uses immutable `createdById` when present; legacy unowned/ambiguous records
 * (`createdById === null`) are restricted to ADMIN.
 */
export function canModifyRecord(
  user: AuthenticatedUser,
  record: { createdById?: string | null; createdBy: string }
): boolean {
  if (user.role === "ADMIN") return true;
  if (record.createdById) {
    return record.createdById === user.id;
  }
  return false;
}
