import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireApiAuth } from "@/lib/auth";
import { allocateInvoiceNumber } from "@/lib/numbering";
import { getCompanySettingsSnapshot } from "@/lib/company";
import { validateInvoicePayload } from "@/lib/validations";

export const dynamic = "force-dynamic";

const VALID_STATUS_FILTERS = ["ALL", "UNPAID", "PARTIALLY PAID", "PAID"];

export async function GET(req: NextRequest) {
  try {
    const auth = await requireApiAuth();
    if (auth.errorResponse) return auth.errorResponse;

    const { searchParams } = new URL(req.url);
    const query = searchParams.get("q")?.trim() || "";
    const status = searchParams.get("status")?.trim() || "";
    const limitParam = parseInt(searchParams.get("limit") || "100", 10);
    const pageParam = parseInt(searchParams.get("page") || "1", 10);
    const take = Math.min(Math.max(1, isNaN(limitParam) ? 100 : limitParam), 200);
    const skip = Math.max(0, (isNaN(pageParam) ? 1 : pageParam) - 1) * take;

    if (status && !VALID_STATUS_FILTERS.includes(status)) {
      return NextResponse.json(
        { error: `Invalid status filter. Allowed values: ${VALID_STATUS_FILTERS.join(", ")}` },
        { status: 400 }
      );
    }

    const whereClause: any = {};
    if (query) {
      whereClause.OR = [
        { invoiceNumber: { contains: query } },
        { customerName: { contains: query } },
      ];
    }
    if (status && status !== "ALL") {
      whereClause.paymentStatus = status;
    }

    const [invoices, total] = await Promise.all([
      prisma.invoice.findMany({
        where: whereClause,
        take,
        skip,
        select: {
          id: true,
          invoiceNumber: true,
          customerName: true,
          invoiceDate: true,
          dueDate: true,
          totalAmount: true,
          amountPaid: true,
          paymentStatus: true,
          createdBy: true,
          createdById: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.invoice.count({ where: whereClause }),
    ]);

    return NextResponse.json(
      {
        invoices,
        pagination: {
          total,
          page: Math.floor(skip / take) + 1,
          limit: take,
          hasMore: skip + invoices.length < total,
        },
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err: any) {
    console.error("Fetch invoices error:", err);
    return NextResponse.json({ error: "Failed to fetch invoices" }, { status: 500 });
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

    const validation = validateInvoicePayload(body);
    if (!validation.success || !validation.data) {
      return NextResponse.json(
        { error: validation.error || "Invalid invoice data" },
        { status: 400 }
      );
    }

    const validData = validation.data;

    const baseSnapshot = await getCompanySettingsSnapshot();
    const companySnapshot = {
      ...baseSnapshot,
      accountName: validData.accountName || baseSnapshot.accountName,
      bankName: validData.bankName || baseSnapshot.bankName,
      accountNumber: validData.accountNumber || baseSnapshot.accountNumber,
      ifscCode: validData.ifscCode || baseSnapshot.ifscCode,
      branch: validData.branch || baseSnapshot.branch,
      upiId: validData.upiId !== undefined ? validData.upiId : (baseSnapshot.upiId || ""),
    };
    const snapshotStr = JSON.stringify(companySnapshot);

    const result = await prisma.$transaction(async (tx) => {
      if (validData.invoiceNumber) {
        const existingInv = await tx.invoice.findUnique({
          where: { invoiceNumber: validData.invoiceNumber },
          select: { id: true },
        });
        if (existingInv) {
          return { conflict: true as const };
        }
      }

      const invoiceNumber = validData.invoiceNumber || (await allocateInvoiceNumber(tx));

      const created = await tx.invoice.create({
        data: {
          invoiceNumber,
          quotationId: validData.quotationId || null,
          invoiceDate: validData.invoiceDate,
          dueDate: validData.dueDate,
          customerName: validData.customerName,
          customerAddress: validData.customerAddress,
          customerMobile: validData.customerMobile,
          customerGst: validData.customerGst,
          subtotal: validData.subtotal,
          gstAmount: validData.gstAmount,
          discount: validData.discount,
          totalAmount: validData.totalAmount,
          amountPaid: validData.amountPaid,
          paymentStatus: validData.paymentStatus,
          paymentMethod: validData.paymentMethod,
          notes: validData.notes,
          companySnapshot: snapshotStr,
          createdBy: user.name || user.username,
          createdById: user.id,
          items: {
            create: validData.items.map((item) => ({
              sortOrder: item.sortOrder,
              description: item.description,
              hsn: item.hsn || null,
              quantity: item.quantity,
              rate: item.rate,
              gstRate: item.gstRate,
              amount: item.amount,
            })),
          },
        },
        include: {
          items: {
            orderBy: { sortOrder: "asc" },
          },
        },
      });

      return { conflict: false as const, invoice: created };
    });

    if (result.conflict) {
      return NextResponse.json(
        { error: `Invoice number "${validData.invoiceNumber}" is already in use by another invoice` },
        { status: 409 }
      );
    }

    revalidatePath("/invoices");
    return NextResponse.json({ success: true, invoice: result.invoice });
  } catch (err: any) {
    if (err?.code === "P2002") {
      return NextResponse.json(
        { error: "Invoice number is already in use by another invoice" },
        { status: 409 }
      );
    }
    console.error("Create invoice error:", err);
    return NextResponse.json(
      { error: err.message || "Failed to create invoice" },
      { status: 500 }
    );
  }
}
