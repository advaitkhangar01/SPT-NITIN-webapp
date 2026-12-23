import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  requireApiAuth,
  verifyPassword,
  hashPassword,
  createSessionToken,
  setSessionCookie,
  isHttpsRequest,
} from "@/lib/auth";
import { checkRateLimit, getClientIp } from "@/lib/rateLimit";

export async function POST(req: NextRequest) {
  try {
    const auth = await requireApiAuth({ allowMustChangePassword: true });
    if (auth.errorResponse) return auth.errorResponse;
    const sessionUser = auth.user;

    const ip = getClientIp(req);
    const rateLimitKey = `pwd_change_${sessionUser.id}_${ip}`;
    const limit = checkRateLimit(rateLimitKey, { windowMs: 15 * 60 * 1000, max: 10 });
    if (!limit.success) {
      return NextResponse.json(
        { error: "Too many password change attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(limit.resetInSec) } }
      );
    }

    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }
    const { currentPassword, newPassword } = body || {};

    if (!currentPassword || typeof currentPassword !== "string") {
      return NextResponse.json(
        { error: "Current password is required" },
        { status: 400 }
      );
    }

    if (!newPassword || typeof newPassword !== "string" || newPassword.length < 6) {
      return NextResponse.json(
        { error: "New password must be at least 6 characters" },
        { status: 400 }
      );
    }

    if (currentPassword === newPassword) {
      return NextResponse.json(
        { error: "New password must be different from your current password" },
        { status: 400 }
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: sessionUser.id },
    });

    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const isValid = await verifyPassword(currentPassword, user.passwordHash);
    if (!isValid) {
      return NextResponse.json(
        { error: "Incorrect current password" },
        { status: 400 }
      );
    }

    const newHash = await hashPassword(newPassword);

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: newHash,
        mustChangePassword: false,
        sessionVersion: { increment: 1 },
      },
    });

    // Refresh session cookie with new sessionVersion
    const token = await createSessionToken({
      userId: updated.id,
      username: updated.username,
      name: updated.name,
      role: updated.role,
      mustChangePassword: false,
      sessionVersion: updated.sessionVersion,
    });
    await setSessionCookie(token, isHttpsRequest(req));

    return NextResponse.json({ success: true, message: "Password updated successfully" });
  } catch (err: any) {
    console.error("Change password error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
