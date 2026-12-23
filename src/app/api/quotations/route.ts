import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireApiAuth } from "@/lib/auth";
import { allocateQuotationNumber } from "@/lib/numbering";
import { getCompanySettingsSnapshot } from "@/lib/company";
import { validateQuotationPayload } from "@/lib/validations";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await requireApiAuth();
    if (auth.errorResponse) return auth.errorResponse;

    const { searchParams } = new URL(req.url);
    const query = searchParams.get("q")?.trim() || "";
    const limitParam = parseInt(searchParams.get("limit") || "100", 10);
    const pageParam = parseInt(searchParams.get("page") || "1", 10);
    const take = Math.min(Math.max(1, isNaN(limitParam) ? 100 : limitParam), 200);
    const skip = Math.max(0, (isNaN(pageParam) ? 1 : pageParam) - 1) * take;

    const whereClause: any = {};
    if (query) {
      whereClause.OR = [
        { quotationNumber: { contains: query } },
        { customerName: { contains: query } },
      ];
    }

    const [quotations, total] = await Promise.all([
      prisma.quotation.findMany({
        where: whereClause,
        take,
        skip,
        select: {
          id: true,
          quotationNumber: true,
          customerName: true,
          date: true,
          systemCapacity: true,
          totalAmount: true,
          createdBy: true,
          createdById: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.quotation.count({ where: whereClause }),
    ]);

    return NextResponse.json(
      {
        quotations,
        pagination: {
          total,
          page: Math.floor(skip / take) + 1,
          limit: take,
          hasMore: skip + quotations.length < total,
        },
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err: any) {
    console.error("Fetch quotations error:", err);
    return NextResponse.json({ error: "Failed to fetch quotations" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireApiAuth();
    if (auth.errorResponse) return auth.errorResponse;
    const user = auth.user;

    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }
    const validation = validateQuotationPayload(body);
    if (!validation.success || !validation.data) {
      return NextResponse.json(
        { error: validation.error || "Invalid quotation data" },
        { status: 400 }
      );
    }

    const validData = validation.data;

    // Capture frozen snapshot of current company settings with customizable bank info
    const baseSnapshot = await getCompanySettingsSnapshot();
    const companySnapshot = {
      ...baseSnapshot,
      showBankDetails: validData.showBankDetails !== false,
      showDocumentsRequired: validData.showDocumentsRequired !== false,
      bankName: validData.bankName || baseSnapshot.bankName,
      accountNumber: validData.accountNumber || baseSnapshot.accountNumber,
      ifscCode: validData.ifscCode || baseSnapshot.ifscCode,
      branch: validData.branch || baseSnapshot.branch,
      accountName: validData.accountName || baseSnapshot.accountName,
    };
    const snapshotStr = JSON.stringify(companySnapshot);

    // Use Prisma transaction to atomically allocate number and save quotation
    const quotation = await prisma.$transaction(async (tx) => {
      const quotationNumber = await allocateQuotationNumber(tx);

      const created = await tx.quotation.create({
        data: {
          quotationNumber,
          date: validData.date,
          customerName: validData.customerName,
          customerAddress: validData.customerAddress,
          customerMobile: validData.customerMobile,
          proposedSystem: validData.proposedSystem,
          connectionType: validData.connectionType,
          systemCapacity: validData.systemCapacity,
          estimatedGeneration: validData.estimatedGeneration,
          validityDays: validData.validityDays,
          totalAmount: validData.totalAmount,
          gstInclusive: validData.gstInclusive,
          investmentNote: validData.investmentNote,
          companySnapshot: snapshotStr,
          createdBy: user.name || user.username,
          createdById: user.id,
          items: {
            create: validData.items.map((item) => ({
              sortOrder: item.sortOrder,
              component: item.component,
              specification: item.specification,
              brandModel: item.brandModel,
              quantity: item.quantity,
            })),
          },
        },
        include: {
          items: {
            orderBy: { sortOrder: "asc" },
          },
        },
      });

      return created;
    });

    revalidatePath("/quotations");
    return NextResponse.json({ success: true, quotation });
  } catch (err: any) {
    console.error("Create quotation error:", err);
    return NextResponse.json(
      { error: err.message || "Failed to create quotation" },
      { status: 500 }
    );
  }
}
