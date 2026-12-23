import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireApiAuth, hashPassword } from "@/lib/auth";

export async function GET() {
  try {
    const auth = await requireApiAuth({ adminOnly: true });
    if (auth.errorResponse) return auth.errorResponse;

    const users = await prisma.user.findMany({
      select: {
        id: true,
        name: true,
        username: true,
        role: true,
        mustChangePassword: true,
        createdAt: true,
      },
      orderBy: { createdAt: "asc" },
    });

    return NextResponse.json({ users });
  } catch {
    return NextResponse.json({ error: "Failed to fetch users" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireApiAuth({ adminOnly: true });
    if (auth.errorResponse) return auth.errorResponse;

    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    const { name, username, password, role } = body || {};

    if (typeof name !== "string" || !name.trim()) {
      return NextResponse.json({ error: "Valid name is required" }, { status: 400 });
    }
    if (name.trim().length > 100) {
      return NextResponse.json({ error: "Name cannot exceed 100 characters" }, { status: 400 });
    }

    if (typeof username !== "string" || username.trim().length < 2 || username.trim().length > 50) {
      return NextResponse.json(
        { error: "Username must be between 2 and 50 characters" },
        { status: 400 }
      );
    }

    const normalizedUsername = username.trim().toLowerCase();
    if (!/^[a-z0-9._-]+$/.test(normalizedUsername)) {
      return NextResponse.json(
        { error: "Username may only contain letters, numbers, dots, underscores, and hyphens" },
        { status: 400 }
      );
    }

    if (typeof password !== "string" || password.length < 6) {
      return NextResponse.json(
        { error: "Password must be at least 6 characters" },
        { status: 400 }
      );
    }

    if (role !== undefined && role !== "ADMIN" && role !== "STAFF") {
      return NextResponse.json(
        { error: "Role must be either ADMIN or STAFF" },
        { status: 400 }
      );
    }

    const existing = await prisma.user.findUnique({
      where: { username: normalizedUsername },
    });

    if (existing) {
      return NextResponse.json(
        { error: "Username is already taken" },
        { status: 409 }
      );
    }

    const passwordHash = await hashPassword(password);

    const user = await prisma.user.create({
      data: {
        name: name.trim(),
        username: normalizedUsername,
        passwordHash,
        role: role === "ADMIN" ? "ADMIN" : "STAFF",
        mustChangePassword: true,
      },
      select: {
        id: true,
        name: true,
        username: true,
        role: true,
        mustChangePassword: true,
        createdAt: true,
      },
    });

    return NextResponse.json({ success: true, user });
  } catch (err: any) {
    if (err?.code === "P2002") {
      return NextResponse.json({ error: "Username is already taken" }, { status: 409 });
    }
    return NextResponse.json({ error: "Failed to create user" }, { status: 500 });
  }
}
