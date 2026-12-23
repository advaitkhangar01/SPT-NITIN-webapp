import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireApiAuth } from "@/lib/auth";
import { generatePdfFromUrl, sanitizePdfFilename } from "@/lib/pdf";

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requireApiAuth();
    if (auth.errorResponse) return auth.errorResponse;

    if (!params.id || typeof params.id !== "string" || !/^[a-zA-Z0-9_-]+$/.test(params.id)) {
      return NextResponse.json({ error: "Invalid quotation ID format" }, { status: 400 });
    }

    const quotation = await prisma.quotation.findUnique({
      where: { id: params.id },
      select: { id: true, quotationNumber: true },
    });

    if (!quotation) {
      return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
    }

    const sessionToken = req.cookies.get("spt_session")?.value;
    const internalPort =
      process.env.PORT ||
      (req.nextUrl.port && req.nextUrl.port !== "80" && req.nextUrl.port !== "443"
        ? req.nextUrl.port
        : "3000");
    const baseUrl = process.env.INTERNAL_BASE_URL || `http://127.0.0.1:${internalPort}`;
    const printUrl = `${baseUrl}/quotations/${params.id}/print`;

    const isDownload = req.nextUrl.searchParams.get("download") === "true";
    const disposition = isDownload ? "attachment" : "inline";
    const safeFilename = sanitizePdfFilename("Quotation", quotation.quotationNumber);

    try {
      const pdfBuffer = await generatePdfFromUrl(printUrl, sessionToken);

      return new NextResponse(new Uint8Array(pdfBuffer), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `${disposition}; filename="${safeFilename}"`,
          "Content-Length": String(pdfBuffer.byteLength),
          "Cache-Control": "private, no-cache, no-store, must-revalidate",
        },
      });
    } catch (pdfErr) {
      console.warn("Puppeteer generation fallback to print page:", pdfErr);
      return new NextResponse(null, {
        status: 302,
        headers: {
          Location: `/quotations/${params.id}/print?autoPrint=true`,
          "Cache-Control": "no-store",
        },
      });
    }
  } catch (err: any) {
    console.error("PDF generation error:", err);
    return NextResponse.json({ error: "Failed to generate PDF" }, { status: 500 });
  }
}
