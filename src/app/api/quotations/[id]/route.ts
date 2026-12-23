import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireApiAuth, canModifyRecord } from "@/lib/auth";
import { validateQuotationPayload } from "@/lib/validations";
import { parseCompanySnapshot } from "@/lib/company";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requireApiAuth();
    if (auth.errorResponse) return auth.errorResponse;

    const quotation = await prisma.quotation.findUnique({
      where: { id: params.id },
      include: {
        items: {
          orderBy: { sortOrder: "asc" },
        },
      },
    });

    if (!quotation) {
      return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
    }

    return NextResponse.json(
      { quotation },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err: any) {
    return NextResponse.json({ error: "Failed to fetch quotation" }, { status: 500 });
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requireApiAuth();
    if (auth.errorResponse) return auth.errorResponse;

    const existing = await prisma.quotation.findUnique({
      where: { id: params.id },
    });

    if (!existing) {
      return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
    }

    if (!canModifyRecord(auth.user, existing)) {
      return NextResponse.json(
        { error: "Forbidden: You can only update quotations created by you" },
        { status: 403 }
      );
    }

    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    if (body.updatedAt !== undefined) {
      const expectedTime = new Date(body.updatedAt).getTime();
      if (Number.isNaN(expectedTime) || expectedTime !== existing.updatedAt.getTime()) {
        return NextResponse.json(
          { error: "Conflict: This quotation was modified by another request. Please reload and try again." },
          { status: 409 }
        );
      }
    }
    const validation = validateQuotationPayload(body);
    if (!validation.success || !validation.data) {
      return NextResponse.json(
        { error: validation.error || "Invalid quotation data" },
        { status: 400 }
      );
    }

    const validData = validation.data;

    const currentSnapshot = parseCompanySnapshot(existing.companySnapshot);
    const updatedSnapshot = {
      ...currentSnapshot,
      showBankDetails: validData.showBankDetails !== false,
      showDocumentsRequired: validData.showDocumentsRequired !== false,
      bankName: validData.bankName || currentSnapshot.bankName,
      accountNumber: validData.accountNumber || currentSnapshot.accountNumber,
      ifscCode: validData.ifscCode || currentSnapshot.ifscCode,
      branch: validData.branch || currentSnapshot.branch,
      accountName: validData.accountName || currentSnapshot.accountName,
    };
    const snapshotStr = JSON.stringify(updatedSnapshot);

    const updated = await prisma.$transaction(async (tx) => {
      // Delete old items and re-create
      await tx.quotationItem.deleteMany({
        where: { quotationId: params.id },
      });

      const q = await tx.quotation.update({
        where: { id: params.id },
        data: {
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
      return q;
    });

    revalidatePath("/quotations");
    revalidatePath(`/quotations/${params.id}`);
    revalidatePath(`/quotations/${params.id}/print`);

    return NextResponse.json({ success: true, quotation: updated });
  } catch (err: any) {
    return NextResponse.json({ error: "Failed to update quotation" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requireApiAuth();
    if (auth.errorResponse) return auth.errorResponse;

    const quotation = await prisma.quotation.findUnique({
      where: { id: params.id },
    });

    if (!quotation) {
      return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
    }

    // Only Admin or creator can delete
    if (!canModifyRecord(auth.user, quotation)) {
      return NextResponse.json(
        { error: "Forbidden: Only admins or the creator can delete this quotation" },
        { status: 403 }
      );
    }

    await prisma.quotation.delete({
      where: { id: params.id },
    });

    revalidatePath("/quotations");
    revalidatePath(`/quotations/${params.id}`);
    revalidatePath(`/quotations/${params.id}/print`);

    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json({ error: "Failed to delete quotation" }, { status: 500 });
  }
}
