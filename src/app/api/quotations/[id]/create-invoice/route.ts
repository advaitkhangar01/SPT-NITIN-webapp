import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireApiAuth } from "@/lib/auth";
import { allocateInvoiceNumber } from "@/lib/numbering";
import { getCompanySettingsSnapshot, parseCompanySnapshot } from "@/lib/company";
import { formatDateDMY } from "@/lib/formatters";
import { calculateInvoiceGst, calculateExactBaseRateFromGross, round2 } from "@/lib/gst";

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requireApiAuth();
    if (auth.errorResponse) return auth.errorResponse;
    const user = auth.user;

    let body: any = {};
    const rawBody = await req.text();
    if (rawBody.trim()) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });
      }
    }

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

    const [baseSettings, dbSettings] = await Promise.all([
      getCompanySettingsSnapshot(),
      prisma.companySettings.findUnique({
        where: { id: "default" },
        select: { defaultGst: true },
      }),
    ]);

    const companySnapshot = parseCompanySnapshot(quotation.companySnapshot, baseSettings);
    const snapshotStr = JSON.stringify(companySnapshot);

    const today = formatDateDMY(new Date());
    const dueDate =
      typeof body.dueDate === "string" && body.dueDate.trim()
        ? body.dueDate.trim()
        : formatDateDMY(new Date(Date.now() + 10 * 24 * 60 * 60 * 1000));

    // Determine authoritative default GST rate (never hardcode 18% if settings/body specify another rate, including 0%)
    const configuredDefaultGst =
      dbSettings && typeof dbSettings.defaultGst === "number" && Number.isFinite(dbSettings.defaultGst)
        ? Math.max(0, Math.min(100, dbSettings.defaultGst))
        : 18;

    const requestedGstRate =
      body.gstRate !== undefined && body.gstRate !== null && Number.isFinite(Number(body.gstRate))
        ? Math.max(0, Math.min(100, Number(body.gstRate)))
        : configuredDefaultGst;

    const discount =
      body.discount !== undefined && Number.isFinite(Number(body.discount))
        ? Math.max(0, round2(Number(body.discount)))
        : 0;

    const customerGst =
      typeof body.customerGst === "string" ? body.customerGst.trim().toUpperCase() : "";
    const isInterState =
      typeof body.isInterState === "boolean" ? body.isInterState : undefined;

    let invoiceItems: Array<{
      description: string;
      hsn?: string;
      quantity: number;
      rate: number;
      gstRate: number;
    }>;

    if (Array.isArray(body.items) && body.items.length > 0) {
      if (body.items.length > 100) {
        return NextResponse.json(
          { error: "An invoice cannot have more than 100 items" },
          { status: 400 }
        );
      }
      invoiceItems = [];
      for (let i = 0; i < body.items.length; i++) {
        const it = body.items[i];
        if (!it || typeof it !== "object") {
          return NextResponse.json({ error: `Item #${i + 1} is invalid` }, { status: 400 });
        }
        const description = typeof it.description === "string" ? it.description.trim() : "";
        if (!description) {
          return NextResponse.json(
            { error: `Item #${i + 1}: Description is required` },
            { status: 400 }
          );
        }
        const quantity = Number(it.quantity);
        if (!Number.isFinite(quantity) || quantity <= 0) {
          return NextResponse.json(
            { error: `Item #${i + 1}: Quantity must be greater than zero` },
            { status: 400 }
          );
        }
        const rate = Number(it.rate);
        if (!Number.isFinite(rate) || rate < 0) {
          return NextResponse.json(
            { error: `Item #${i + 1}: Rate must be non-negative` },
            { status: 400 }
          );
        }
        const itemGstRate =
          it.gstRate !== undefined && it.gstRate !== null
            ? Number(it.gstRate)
            : requestedGstRate;
        if (!Number.isFinite(itemGstRate) || itemGstRate < 0 || itemGstRate > 100) {
          return NextResponse.json(
            { error: `Item #${i + 1}: GST rate must be between 0% and 100%` },
            { status: 400 }
          );
        }
        invoiceItems.push({
          description,
          hsn: typeof it.hsn === "string" && it.hsn.trim() ? it.hsn.trim() : "8541",
          quantity,
          rate: round2(rate),
          gstRate: itemGstRate,
        });
      }
    } else {
      const total = Math.max(0, Number(quotation.totalAmount) || 0);
      const baseRate = quotation.gstInclusive
        ? calculateExactBaseRateFromGross(total, requestedGstRate, 1)
        : round2(total);

      invoiceItems = [
        {
          description: `Solar PV System Installation (${quotation.systemCapacity || "3.00 kW"} ${quotation.proposedSystem || "Rooftop Solar"})`,
          hsn: "8541",
          quantity: 1,
          rate: baseRate,
          gstRate: requestedGstRate,
        },
      ];
    }

    const gstCalc = calculateInvoiceGst(invoiceItems, {
      companyGst: companySnapshot.gstNumber,
      customerGst,
      isInterState,
      discount,
    });

    if (discount > gstCalc.subtotal) {
      return NextResponse.json(
        { error: "Discount cannot exceed subtotal amount" },
        { status: 400 }
      );
    }

    // For GST-inclusive quotations with default single-item conversion and no discount,
    // use exact roundedTotalAmount if within 1 rupee of quotation.totalAmount so totals match cleanly.
    const finalTotalAmount =
      quotation.gstInclusive &&
      !Array.isArray(body.items) &&
      discount === 0 &&
      Math.abs(gstCalc.roundedTotalAmount - (quotation.totalAmount || 0)) <= 1
        ? gstCalc.roundedTotalAmount
        : gstCalc.totalAmount;

    const invoice = await prisma.$transaction(async (tx) => {
      const invoiceNumber = await allocateInvoiceNumber(tx);

      const created = await tx.invoice.create({
        data: {
          invoiceNumber,
          quotationId: quotation.id,
          invoiceDate: today,
          dueDate,
          customerName: quotation.customerName,
          customerAddress: quotation.customerAddress || "",
          customerMobile: quotation.customerMobile || "",
          customerGst,
          subtotal: gstCalc.subtotal,
          gstAmount: gstCalc.totalGst,
          discount: gstCalc.discount,
          totalAmount: finalTotalAmount,
          amountPaid: 0,
          paymentStatus: "UNPAID",
          paymentMethod: "Bank Transfer",
          notes:
            typeof body.notes === "string" && body.notes.trim()
              ? body.notes.trim()
              : `Created from Quotation ${quotation.quotationNumber}`,
          companySnapshot: snapshotStr,
          createdBy: user.name || user.username,
          createdById: user.id,
          items: {
            create: gstCalc.items.map((it, idx) => ({
              sortOrder: idx,
              description: it.description,
              hsn: it.hsn || null,
              quantity: it.quantity,
              rate: it.rate,
              gstRate: it.gstRate,
              amount: it.taxableAmount,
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

    return NextResponse.json({ success: true, invoice });
  } catch (err: any) {
    console.error("Create invoice from quotation error:", err);
    return NextResponse.json(
      { error: "Failed to create invoice from quotation" },
      { status: 500 }
    );
  }
}
