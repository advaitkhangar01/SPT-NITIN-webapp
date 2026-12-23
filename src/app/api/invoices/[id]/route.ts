import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { COMPANY_BRAND_NAME } from "@/lib/company";
import { prisma } from "@/lib/prisma";
import { requireApiAuth, canModifyRecord } from "@/lib/auth";
import { validateInvoicePayload, reconcilePaymentStatus } from "@/lib/validations";
import { round2 } from "@/lib/gst";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requireApiAuth();
    if (auth.errorResponse) return auth.errorResponse;

    const invoice = await prisma.invoice.findUnique({
      where: { id: params.id },
      include: {
        items: {
          orderBy: { sortOrder: "asc" },
        },
      },
    });

    if (!invoice) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }

    return NextResponse.json(
      { invoice },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch {
    return NextResponse.json({ error: "Failed to fetch invoice" }, { status: 500 });
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requireApiAuth();
    if (auth.errorResponse) return auth.errorResponse;

    const existing = await prisma.invoice.findUnique({
      where: { id: params.id },
    });

    if (!existing) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }

    if (!canModifyRecord(auth.user, existing)) {
      return NextResponse.json(
        { error: "Forbidden: You can only update invoices created by you" },
        { status: 403 }
      );
    }

    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });
    }

    if (body.updatedAt !== undefined) {
      const expectedTime = new Date(body.updatedAt).getTime();
      if (Number.isNaN(expectedTime) || expectedTime !== existing.updatedAt.getTime()) {
        return NextResponse.json(
          { error: "Conflict: This invoice was modified by another request. Please reload and try again." },
          { status: 409 }
        );
      }
    }

    // Support partial payment-only updates (e.g. Mark as Paid button in /invoices list)
    const isPaymentOnlyUpdate =
      body.items === undefined &&
      body.customerName === undefined &&
      (body.amountPaid !== undefined || body.paymentStatus !== undefined || body.paymentMethod !== undefined);

    if (isPaymentOnlyUpdate) {
      const amountPaid =
        body.amountPaid !== undefined
          ? round2(Number(body.amountPaid))
          : existing.amountPaid;

      if (!Number.isFinite(amountPaid) || amountPaid < 0) {
        return NextResponse.json(
          { error: "Amount paid must be a non-negative number" },
          { status: 400 }
        );
      }
      if (amountPaid > existing.totalAmount) {
        return NextResponse.json(
          { error: "Amount paid cannot exceed total invoice amount" },
          { status: 400 }
        );
      }

      const paymentReconciliation = reconcilePaymentStatus(
        amountPaid,
        existing.totalAmount,
        body.paymentStatus
      );
      if (!paymentReconciliation.success) {
        return NextResponse.json(
          { error: paymentReconciliation.error },
          { status: 400 }
        );
      }

      const updated = await prisma.invoice.update({
        where: { id: params.id },
        data: {
          amountPaid,
          paymentStatus: paymentReconciliation.status,
          paymentMethod:
            typeof body.paymentMethod === "string" && body.paymentMethod.trim()
              ? body.paymentMethod.trim()
              : existing.paymentMethod,
        },
        include: {
          items: { orderBy: { sortOrder: "asc" } },
        },
      });

      revalidatePath("/invoices");
      revalidatePath(`/invoices/${params.id}`);
      revalidatePath(`/invoices/${params.id}/print`);
      return NextResponse.json({ success: true, invoice: updated });
    }

    const validation = validateInvoicePayload(body);
    if (!validation.success || !validation.data) {
      return NextResponse.json(
        { error: validation.error || "Invalid invoice data" },
        { status: 400 }
      );
    }

    const validData = validation.data;
    const targetInvoiceNumber = validData.invoiceNumber || existing.invoiceNumber;

    let existingSnapshot: any = {};
    try {
      existingSnapshot = JSON.parse(existing.companySnapshot || "{}");
    } catch {}

    const updatedSnapshot = {
      ...existingSnapshot,
      accountName: COMPANY_BRAND_NAME,
      bankName: validData.bankName || existingSnapshot.bankName || "Maharashtra State Co-operative Bank",
      accountNumber: validData.accountNumber || existingSnapshot.accountNumber || "0058107040000460",
      ifscCode: validData.ifscCode || existingSnapshot.ifscCode || "MSCI0082056",
      branch: validData.branch || existingSnapshot.branch || "Nagpur Branch",
      upiId: validData.upiId !== undefined ? validData.upiId : (existingSnapshot.upiId || ""),
    };

    const result = await prisma.$transaction(async (tx) => {
      if (targetInvoiceNumber !== existing.invoiceNumber) {
        const conflict = await tx.invoice.findFirst({
          where: {
            invoiceNumber: targetInvoiceNumber,
            NOT: { id: params.id },
          },
          select: { id: true },
        });
        if (conflict) {
          return { conflict: true as const };
        }
      }

      await tx.invoiceItem.deleteMany({
        where: { invoiceId: params.id },
      });

      const inv = await tx.invoice.update({
        where: { id: params.id },
        data: {
          invoiceNumber: targetInvoiceNumber,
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
          companySnapshot: JSON.stringify(updatedSnapshot),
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

      return { conflict: false as const, invoice: inv };
    });

    if (result.conflict) {
      return NextResponse.json(
        { error: `Invoice number "${targetInvoiceNumber}" is already in use by another invoice` },
        { status: 409 }
      );
    }

    revalidatePath("/invoices");
    revalidatePath(`/invoices/${params.id}`);
    revalidatePath(`/invoices/${params.id}/print`);

    return NextResponse.json({ success: true, invoice: result.invoice });
  } catch (err: any) {
    if (err?.code === "P2002") {
      return NextResponse.json(
        { error: "Invoice number is already in use by another invoice" },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: "Failed to update invoice" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requireApiAuth();
    if (auth.errorResponse) return auth.errorResponse;

    const invoice = await prisma.invoice.findUnique({
      where: { id: params.id },
    });

    if (!invoice) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }

    if (!canModifyRecord(auth.user, invoice)) {
      return NextResponse.json(
        { error: "Forbidden: Only admins or the creator can delete this invoice" },
        { status: 403 }
      );
    }

    await prisma.invoice.delete({
      where: { id: params.id },
    });

    revalidatePath("/invoices");
    revalidatePath(`/invoices/${params.id}`);
    revalidatePath(`/invoices/${params.id}/print`);

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Failed to delete invoice" }, { status: 500 });
  }
}
