import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireApiAuth } from "@/lib/auth";
import { COMPANY_BRAND_NAME, sanitizeBusinessEmail } from "@/lib/company";

function validateOptionalString(
  val: unknown,
  fieldLabel: string,
  maxLen: number,
  required = false
): { ok: true; value?: string } | { ok: false; error: string } {
  if (val === undefined || val === null) {
    if (required) return { ok: false, error: `${fieldLabel} is required` };
    return { ok: true, value: undefined };
  }
  if (typeof val !== "string") {
    return { ok: false, error: `${fieldLabel} must be a text value` };
  }
  const trimmed = val.trim();
  if (required && !trimmed) {
    return { ok: false, error: `${fieldLabel} cannot be empty` };
  }
  if (trimmed.length > maxLen) {
    return { ok: false, error: `${fieldLabel} cannot exceed ${maxLen} characters` };
  }
  return { ok: true, value: trimmed };
}

export async function GET() {
  try {
    const auth = await requireApiAuth();
    if (auth.errorResponse) return auth.errorResponse;

    let settings = await prisma.companySettings.findUnique({
      where: { id: "default" },
    });

    if (!settings) {
      settings = await prisma.companySettings.create({
        data: { id: "default" },
      });
    }

    const sanitizedSettings = {
      ...settings,
      companyName: COMPANY_BRAND_NAME,
      displayName: COMPANY_BRAND_NAME,
      accountName: COMPANY_BRAND_NAME,
      email: sanitizeBusinessEmail(settings.email),
    };

    return NextResponse.json({ settings: sanitizedSettings });
  } catch {
    return NextResponse.json({ error: "Failed to fetch settings" }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const auth = await requireApiAuth({
      adminOnly: true,
      forbiddenMessage: "Only administrators can modify company settings",
    });
    if (auth.errorResponse) return auth.errorResponse;

    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid settings payload" }, { status: 400 });
    }

    const taglineRes = validateOptionalString(body.tagline, "Tagline", 150, true);
    if (!taglineRes.ok) return NextResponse.json({ error: taglineRes.error }, { status: 400 });

    const gstRes = validateOptionalString(body.gstNumber, "GST number", 30, true);
    if (!gstRes.ok) return NextResponse.json({ error: gstRes.error }, { status: 400 });

    const phoneRes = validateOptionalString(body.phone, "Phone", 30, true);
    if (!phoneRes.ok) return NextResponse.json({ error: phoneRes.error }, { status: 400 });

    const addressRes = validateOptionalString(body.address, "Address", 500, true);
    if (!addressRes.ok) return NextResponse.json({ error: addressRes.error }, { status: 400 });

    const emailRes = validateOptionalString(body.email, "Email", 150, true);
    if (!emailRes.ok) return NextResponse.json({ error: emailRes.error }, { status: 400 });
    if (emailRes.value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRes.value)) {
      return NextResponse.json({ error: "Invalid email address format" }, { status: 400 });
    }

    const logoRes = validateOptionalString(body.logoPath, "Logo path", 200);
    if (!logoRes.ok) return NextResponse.json({ error: logoRes.error }, { status: 400 });
    if (logoRes.value && !logoRes.value.startsWith("/")) {
      return NextResponse.json(
        { error: "Logo path must be a relative path starting with /" },
        { status: 400 }
      );
    }

    const qPrefixRes = validateOptionalString(body.quotationPrefix, "Quotation prefix", 20, true);
    if (!qPrefixRes.ok) return NextResponse.json({ error: qPrefixRes.error }, { status: 400 });

    const iPrefixRes = validateOptionalString(body.invoicePrefix, "Invoice prefix", 20, true);
    if (!iPrefixRes.ok) return NextResponse.json({ error: iPrefixRes.error }, { status: 400 });

    const accNumRes = validateOptionalString(body.accountNumber, "Account number", 40);
    if (!accNumRes.ok) return NextResponse.json({ error: accNumRes.error }, { status: 400 });

    const ifscRes = validateOptionalString(body.ifscCode, "IFSC code", 20);
    if (!ifscRes.ok) return NextResponse.json({ error: ifscRes.error }, { status: 400 });

    const bankRes = validateOptionalString(body.bankName, "Bank name", 150);
    if (!bankRes.ok) return NextResponse.json({ error: bankRes.error }, { status: 400 });

    const branchRes = validateOptionalString(body.branch, "Branch", 100);
    if (!branchRes.ok) return NextResponse.json({ error: branchRes.error }, { status: 400 });

    const upiRes = validateOptionalString(body.upiId, "UPI ID", 100);
    if (!upiRes.ok) return NextResponse.json({ error: upiRes.error }, { status: 400 });

    const nextQNum = Number(body.nextQuotationNumber);
    if (!Number.isInteger(nextQNum) || nextQNum < 1 || nextQNum > 999999999) {
      return NextResponse.json(
        { error: "Next quotation number must be a positive integer" },
        { status: 400 }
      );
    }

    const nextINum = Number(body.nextInvoiceNumber);
    if (!Number.isInteger(nextINum) || nextINum < 1 || nextINum > 999999999) {
      return NextResponse.json(
        { error: "Next invoice number must be a positive integer" },
        { status: 400 }
      );
    }

    const validityDays = Number(body.defaultValidityDays);
    if (!Number.isInteger(validityDays) || validityDays < 1 || validityDays > 365) {
      return NextResponse.json(
        { error: "Default validity days must be an integer between 1 and 365" },
        { status: 400 }
      );
    }

    const rawGst = body.defaultGst;
    const defaultGst =
      rawGst === undefined || rawGst === null || rawGst === "" ? 18.0 : Number(rawGst);
    if (!Number.isFinite(defaultGst) || defaultGst < 0 || defaultGst > 100) {
      return NextResponse.json(
        { error: "Default GST rate must be a number between 0 and 100" },
        { status: 400 }
      );
    }

    const sanitizedEmail = sanitizeBusinessEmail(emailRes.value);

    const updated = await prisma.companySettings.upsert({
      where: { id: "default" },
      update: {
        companyName: COMPANY_BRAND_NAME,
        displayName: COMPANY_BRAND_NAME,
        tagline: taglineRes.value!,
        gstNumber: gstRes.value!.toUpperCase(),
        phone: phoneRes.value!,
        email: sanitizedEmail,
        address: addressRes.value!,
        logoPath: logoRes.value || "/logo.png",
        quotationPrefix: qPrefixRes.value!,
        invoicePrefix: iPrefixRes.value!,
        nextQuotationNumber: nextQNum,
        nextInvoiceNumber: nextINum,
        defaultValidityDays: validityDays,
        defaultGst,
        accountName: COMPANY_BRAND_NAME,
        accountNumber: accNumRes.value || "0058107040000460",
        ifscCode: (ifscRes.value || "MSCI0082056").toUpperCase(),
        bankName: bankRes.value || "Maharashtra State Co-operative Bank",
        branch: branchRes.value || "Nagpur Branch",
        upiId: upiRes.value ?? "",
      },
      create: {
        id: "default",
        companyName: COMPANY_BRAND_NAME,
        displayName: COMPANY_BRAND_NAME,
        tagline: taglineRes.value!,
        gstNumber: gstRes.value!.toUpperCase(),
        phone: phoneRes.value!,
        email: sanitizedEmail,
        address: addressRes.value!,
        logoPath: logoRes.value || "/logo.png",
        quotationPrefix: qPrefixRes.value!,
        invoicePrefix: iPrefixRes.value!,
        nextQuotationNumber: nextQNum,
        nextInvoiceNumber: nextINum,
        defaultValidityDays: validityDays,
        defaultGst,
        accountName: COMPANY_BRAND_NAME,
        accountNumber: accNumRes.value || "0058107040000460",
        ifscCode: (ifscRes.value || "MSCI0082056").toUpperCase(),
        bankName: bankRes.value || "Maharashtra State Co-operative Bank",
        branch: branchRes.value || "Nagpur Branch",
        upiId: upiRes.value ?? "",
      },
    });

    return NextResponse.json({ success: true, settings: updated });
  } catch (err: any) {
    console.error("Update settings error:", err);
    return NextResponse.json({ error: "Failed to update settings" }, { status: 500 });
  }
}
