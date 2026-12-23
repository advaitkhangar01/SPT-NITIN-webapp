import { prisma } from "./prisma";

export const COMPANY_BRAND_NAME = "SHASHIKALA POWER TECH";

export interface CompanySnapshot {
  companyName: string;
  displayName: string;
  tagline: string;
  gstNumber: string;
  phone: string;
  email: string;
  website?: string;
  address: string;
  logoPath: string;
  accountName?: string;
  accountNumber?: string;
  ifscCode?: string;
  bankName?: string;
  branch?: string;
  upiId?: string;
  panNumber?: string;
  showBankDetails?: boolean;
  showDocumentsRequired?: boolean;
}

export function sanitizeBusinessEmail(email?: string | null): string {
  if (!email || typeof email !== "string" || email.trim() === "") {
    return "contact@shashikalapowertech.in";
  }
  const trimmed = email.trim();
  const lower = trimmed.toLowerCase();
  if (lower.includes("gmail") || lower.endsWith("@shashikalapowertech.com")) {
    return "contact@shashikalapowertech.in";
  }
  return trimmed;
}

export async function getCompanySettingsSnapshot(): Promise<CompanySnapshot> {
  try {
    let settings = await prisma.companySettings.findUnique({
      where: { id: "default" },
    });

    if (!settings) {
      settings = await prisma.companySettings.create({
        data: { id: "default" },
      });
    }

    return {
      companyName: COMPANY_BRAND_NAME,
      displayName: COMPANY_BRAND_NAME,
      tagline: settings.tagline,
      gstNumber: settings.gstNumber,
      phone: settings.phone,
      email: sanitizeBusinessEmail(settings.email),
      website: "www.shashikalapowertech.in",
      address: settings.address,
      logoPath: settings.logoPath || "/logo.png",
      accountName: COMPANY_BRAND_NAME,
      accountNumber: settings.accountNumber || "0058107040000460",
      ifscCode: settings.ifscCode || "MSCI0082056",
      bankName: settings.bankName || "Maharashtra State Co-operative Bank",
      branch: settings.branch || "Nagpur Branch",
      upiId: settings.upiId || "",
    };
  } catch (err) {
    console.error("Error fetching company settings snapshot:", err);
    return parseCompanySnapshot(null);
  }
}

export function parseCompanySnapshot(snapshotStr: string | null | undefined, fallback?: CompanySnapshot): CompanySnapshot {
  const defaultBankData = {
    accountName: COMPANY_BRAND_NAME,
    accountNumber: "0058107040000460",
    ifscCode: "MSCI0082056",
    bankName: "Maharashtra State Co-operative Bank",
    branch: "Nagpur Branch",
    upiId: "",
  };

  const defaultObj: CompanySnapshot = {
    companyName: COMPANY_BRAND_NAME,
    displayName: COMPANY_BRAND_NAME,
    tagline: "SOLAR & ENERGY SOLUTIONS",
    gstNumber: "27AJRPN3091N1ZE",
    phone: "+91 95271 61595",
    email: "contact@shashikalapowertech.in",
    website: "www.shashikalapowertech.in",
    address: "Plot No. 80, Shivaji Colony, Behind Nasare Hall, Hudkeshwar Road, Nagpur-440034",
    logoPath: "/logo.png",
    showBankDetails: true,
    showDocumentsRequired: true,
    ...defaultBankData,
  };

  if (!snapshotStr) {
    const res = fallback ? { ...defaultBankData, ...fallback } : defaultObj;
    return {
      ...res,
      companyName: COMPANY_BRAND_NAME,
      displayName: COMPANY_BRAND_NAME,
      accountName: COMPANY_BRAND_NAME,
      email: sanitizeBusinessEmail(res.email),
    };
  }

  try {
    const parsed = JSON.parse(snapshotStr);
    const resolvedEmail = sanitizeBusinessEmail(parsed.email || fallback?.email);
    return {
      ...defaultBankData,
      ...(fallback || {}),
      ...parsed,
      companyName: COMPANY_BRAND_NAME,
      displayName: COMPANY_BRAND_NAME,
      accountName: COMPANY_BRAND_NAME,
      email: resolvedEmail,
    };
  } catch (err) {
    const res = fallback ? { ...defaultBankData, ...fallback } : defaultObj;
    return {
      ...res,
      companyName: COMPANY_BRAND_NAME,
      displayName: COMPANY_BRAND_NAME,
      accountName: COMPANY_BRAND_NAME,
      email: sanitizeBusinessEmail(res.email),
    };
  }
}

