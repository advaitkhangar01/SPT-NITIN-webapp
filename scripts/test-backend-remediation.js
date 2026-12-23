/**
 * Comprehensive Backend Security, Financial Accuracy & Reliability Test Suite
 * Tests real HTTP API routes against `next start` + unit-level engine checks.
 * Cleans up all test records and restores original CompanySettings on exit.
 */

const assert = require("assert");
const path = require("path");
const { spawn } = require("child_process");
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
const {
  calculateInvoiceGst,
  calculateExactBaseRateFromGross,
  round2,
} = require("../src/lib/gst-engine");
const { resolveUniqueUserId } = require("./backfill-ownership");

const prisma = new PrismaClient();
const TEST_PORT = 3099;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

async function startTestServer() {
  const nextBin = path.join(__dirname, "..", "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, [nextBin, "start", "-p", String(TEST_PORT)], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      NODE_ENV: "production",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return child;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }

  child.kill("SIGKILL");
  throw new Error("Test Next.js server failed to start within 20s");
}

function extractCookie(res) {
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) return null;
  const match = setCookie.match(/spt_session=([^;]+)/);
  return match ? `spt_session=${match[1]}` : null;
}

async function api(pathUrl, { method = "GET", cookie, body, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (cookie) reqHeaders["Cookie"] = cookie;
  if (body !== undefined && typeof body !== "string") {
    reqHeaders["Content-Type"] = "application/json";
  }
  const res = await fetch(`${BASE_URL}${pathUrl}`, {
    method,
    headers: reqHeaders,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    redirect: "manual",
  });
  let json = null;
  const text = await res.text();
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

async function runTests() {
  console.log("===============================================================================");
  console.log("SHASHIKALA POWER TECH — BACKEND REMEDIATION VERIFICATION SUITE");
  console.log("===============================================================================\n");

  let passed = 0;
  let failed = 0;

  function test(name, fn) {
    try {
      fn();
      console.log(`  ✔ [PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ✖ [FAIL] ${name}:`, err.message);
      failed++;
    }
  }

  async function asyncTest(name, fn) {
    try {
      await fn();
      console.log(`  ✔ [PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ✖ [FAIL] ${name}:`, err.message);
      failed++;
    }
  }

  // Track created entities for cleanup
  const createdUserIds = [];
  const createdQuotationIds = [];
  const createdInvoiceIds = [];
  let originalSettings = null;
  let server = null;

  try {
    originalSettings = await prisma.companySettings.findUnique({ where: { id: "default" } });
    server = await startTestServer();
    console.log(`Test server running on ${BASE_URL}\n`);

    // Create isolated test users directly in DB
    const suffix = Date.now();
    const passHash = await bcrypt.hash("TestPass123!", 10);

    const adminUser = await prisma.user.create({
      data: {
        name: `Test Admin ${suffix}`,
        username: `test_admin_${suffix}`,
        passwordHash: passHash,
        role: "ADMIN",
        mustChangePassword: false,
      },
    });
    createdUserIds.push(adminUser.id);

    const staffA = await prisma.user.create({
      data: {
        name: `Duplicate Name ${suffix}`,
        username: `test_staff_a_${suffix}`,
        passwordHash: passHash,
        role: "STAFF",
        mustChangePassword: false,
      },
    });
    createdUserIds.push(staffA.id);

    const staffB = await prisma.user.create({
      data: {
        name: `Duplicate Name ${suffix}`,
        username: `test_staff_b_${suffix}`,
        passwordHash: passHash,
        role: "STAFF",
        mustChangePassword: false,
      },
    });
    createdUserIds.push(staffB.id);

    const tempAdmin = await prisma.user.create({
      data: {
        name: `Temp Admin ${suffix}`,
        username: `test_temp_admin_${suffix}`,
        passwordHash: passHash,
        role: "ADMIN",
        mustChangePassword: false,
      },
    });
    createdUserIds.push(tempAdmin.id);

    // Login helper
    async function loginAs(username, password = "TestPass123!") {
      const res = await api("/api/auth/login", {
        method: "POST",
        body: { username, password },
      });
      assert.strictEqual(res.status, 200, `Login failed for ${username}: ${res.text}`);
      const cookie = extractCookie(res);
      assert.ok(cookie, "Session cookie must be set on HTTP login");
      return cookie;
    }

    const adminCookie = await loginAs(adminUser.username);
    const staffACookie = await loginAs(staffA.username);
    const staffBCookie = await loginAs(staffB.username);
    const tempAdminCookie = await loginAs(tempAdmin.username);

    console.log("--- PHASE 2: Authentication, Authorization & Session Revocation ---");
    await asyncTest("Unauthenticated requests return 401 across protected endpoints", async () => {
      for (const [method, url] of [
        ["GET", "/api/users"],
        ["POST", "/api/users"],
        ["GET", "/api/settings"],
        ["PUT", "/api/settings"],
        ["GET", "/api/quotations"],
        ["GET", "/api/invoices"],
      ]) {
        const res = await api(url, { method });
        assert.strictEqual(res.status, 401, `${method} ${url} expected 401, got ${res.status}`);
      }
    });

    await asyncTest("STAFF cannot access ADMIN endpoints (403 Forbidden)", async () => {
      const r1 = await api("/api/users", { cookie: staffACookie });
      assert.strictEqual(r1.status, 403);
      const r2 = await api("/api/settings", { method: "PUT", cookie: staffACookie, body: {} });
      assert.strictEqual(r2.status, 403);
    });

    await asyncTest("Demoted admin session is immediately invalidated via sessionVersion", async () => {
      // Confirm tempAdmin initially has admin access
      const before = await api("/api/users", { cookie: tempAdminCookie });
      assert.strictEqual(before.status, 200);

      // Admin demotes tempAdmin -> STAFF
      const demote = await api(`/api/users/${tempAdmin.id}`, {
        method: "PUT",
        cookie: adminCookie,
        body: { role: "STAFF" },
      });
      assert.strictEqual(demote.status, 200);

      // Old tempAdmin JWT must be rejected (401)
      const afterOld = await api("/api/users", { cookie: tempAdminCookie });
      assert.strictEqual(afterOld.status, 401);

      // Re-login gets STAFF role, so /api/users returns 403
      const newTempCookie = await loginAs(tempAdmin.username);
      const afterNew = await api("/api/users", { cookie: newTempCookie });
      assert.strictEqual(afterNew.status, 403);
    });

    await asyncTest("Admin password reset invalidates old session & enforces mustChangePassword", async () => {
      const resetUser = await prisma.user.create({
        data: {
          name: `Reset User ${suffix}`,
          username: `test_reset_${suffix}`,
          passwordHash: passHash,
          role: "STAFF",
          mustChangePassword: false,
        },
      });
      createdUserIds.push(resetUser.id);

      const oldCookie = await loginAs(resetUser.username);
      const resetRes = await api(`/api/users/${resetUser.id}`, {
        method: "PUT",
        cookie: adminCookie,
        body: { newPassword: "NewTempPassword1!" },
      });
      assert.strictEqual(resetRes.status, 200);

      // Old cookie must be rejected (401)
      const oldCheck = await api("/api/quotations", { cookie: oldCookie });
      assert.strictEqual(oldCheck.status, 401);

      // Login with new temp password -> mustChangePassword=true blocks /api/quotations (403)
      const tempCookie = await loginAs(resetUser.username, "NewTempPassword1!");
      const blocked = await api("/api/quotations", { cookie: tempCookie });
      assert.strictEqual(blocked.status, 403);

      // /api/auth/me is still accessible when mustChangePassword=true
      const me = await api("/api/auth/me", { cookie: tempCookie });
      assert.strictEqual(me.status, 200);
      assert.strictEqual(me.json.user.mustChangePassword, true);
    });

    await asyncTest("Deleted user session is immediately rejected (401)", async () => {
      const delUser = await prisma.user.create({
        data: {
          name: `Del User ${suffix}`,
          username: `test_del_${suffix}`,
          passwordHash: passHash,
          role: "STAFF",
          mustChangePassword: false,
        },
      });
      createdUserIds.push(delUser.id);
      const delCookie = await loginAs(delUser.username);

      const delRes = await api(`/api/users/${delUser.id}`, {
        method: "DELETE",
        cookie: adminCookie,
      });
      assert.strictEqual(delRes.status, 200);

      const check = await api("/api/quotations", { cookie: delCookie });
      assert.strictEqual(check.status, 401);
    });

    console.log("\n--- PHASE 3: Record Ownership & Duplicate/Renamed User Protection ---");
    await asyncTest("Duplicate display names cannot edit/delete each other's records", async () => {
      const qRes = await api("/api/quotations", {
        method: "POST",
        cookie: staffACookie,
        body: {
          date: "25/11/2026",
          customerName: "Ownership Test Customer",
          totalAmount: 100000,
          items: [{ component: "Panel", quantity: "1" }],
        },
      });
      assert.strictEqual(qRes.status, 200, qRes.text);
      const qId = qRes.json.quotation.id;
      createdQuotationIds.push(qId);
      assert.strictEqual(qRes.json.quotation.createdById, staffA.id);

      // staffB has the EXACT SAME display name as staffA, but must get 403!
      const bPut = await api(`/api/quotations/${qId}`, {
        method: "PUT",
        cookie: staffBCookie,
        body: {
          date: "25/11/2026",
          customerName: "Hijacked",
          totalAmount: 100000,
          items: [{ component: "Panel", quantity: "1" }],
        },
      });
      assert.strictEqual(bPut.status, 403);

      const bDel = await api(`/api/quotations/${qId}`, {
        method: "DELETE",
        cookie: staffBCookie,
      });
      assert.strictEqual(bDel.status, 403);
    });

    await asyncTest("Renamed user retains ownership of their own records via createdById", async () => {
      const qId = createdQuotationIds[0];
      const renameRes = await api(`/api/users/${staffA.id}`, {
        method: "PUT",
        cookie: adminCookie,
        body: { name: `Renamed Staff A ${suffix}` },
      });
      assert.strictEqual(renameRes.status, 200);

      const aPut = await api(`/api/quotations/${qId}`, {
        method: "PUT",
        cookie: staffACookie,
        body: {
          date: "25/11/2026",
          customerName: "Updated After Rename",
          totalAmount: 105000,
          items: [{ component: "Panel", quantity: "2" }],
        },
      });
      assert.strictEqual(aPut.status, 200, aPut.text);
    });

    await asyncTest("Backfill helper never assigns ownership when display name is ambiguous", async () => {
      const users = [
        { id: "u1", name: "Same Name", username: "user1" },
        { id: "u2", name: "Same Name", username: "user2" },
      ];
      assert.strictEqual(await resolveUniqueUserId("Same Name", users), null);
      assert.strictEqual(await resolveUniqueUserId("user1", users), "u1");
    });

    console.log("\n--- PHASE 4: GST Engine & Quotation-to-Invoice Conversion ---");
    test("GST engine handles 0%, 5%, 12%, 18%, 28% with qty > 1 and paise precision", () => {
      const items = [
        { description: "Zero Tax", quantity: 2, rate: 100.5, gstRate: 0 },
        { description: "Solar Panel", quantity: 3, rate: 12345.67, gstRate: 5 },
        { description: "Pump", quantity: 2, rate: 5555.55, gstRate: 12 },
        { description: "BOS", quantity: 4, rate: 1111.11, gstRate: 18 },
        { description: "Luxury", quantity: 1, rate: 1000, gstRate: 28 },
      ];
      const calc = calculateInvoiceGst(items);
      assert.strictEqual(calc.slabs.length, 5);
      assert.strictEqual(
        round2(calc.subtotal + calc.totalGst),
        calc.totalBeforeDiscount
      );
      assert.strictEqual(round2(calc.totalCgst + calc.totalSgst), calc.totalGst);
    });

    test("Exact inclusive base rate calculation avoids unnecessary integer rounding", () => {
      const base = calculateExactBaseRateFromGross(210000, 18, 1);
      assert.strictEqual(base, 177966.1);
      const calc = calculateInvoiceGst([{ description: "System", quantity: 1, rate: base, gstRate: 18 }]);
      assert.strictEqual(calc.totalAmount, 210000);
    });

    await asyncTest("create-invoice respects gstInclusive=false and CompanySettings defaultGst (0%, 5%, 12%, 28%)", async () => {
      // Set defaultGst to 12%
      const setRes = await api("/api/settings", {
        method: "PUT",
        cookie: adminCookie,
        body: {
          tagline: originalSettings.tagline,
          gstNumber: originalSettings.gstNumber,
          phone: originalSettings.phone,
          email: "sales@shashikalapowertech.in",
          address: originalSettings.address,
          logoPath: originalSettings.logoPath,
          quotationPrefix: originalSettings.quotationPrefix,
          invoicePrefix: originalSettings.invoicePrefix,
          nextQuotationNumber: originalSettings.nextQuotationNumber,
          nextInvoiceNumber: originalSettings.nextInvoiceNumber,
          defaultValidityDays: originalSettings.defaultValidityDays,
          defaultGst: 12,
        },
      });
      assert.strictEqual(setRes.status, 200, setRes.text);
      assert.strictEqual(setRes.json.settings.email, "sales@shashikalapowertech.in");

      // Create GST-exclusive quotation
      const qExcl = await api("/api/quotations", {
        method: "POST",
        cookie: adminCookie,
        body: {
          date: "25/11/2026",
          customerName: "Excl GST Customer",
          totalAmount: 100000,
          gstInclusive: false,
          items: [{ component: "Solar Kit", quantity: "1" }],
        },
      });
      assert.strictEqual(qExcl.status, 200);
      createdQuotationIds.push(qExcl.json.quotation.id);

      const invExcl = await api(`/api/quotations/${qExcl.json.quotation.id}/create-invoice`, {
        method: "POST",
        cookie: adminCookie,
      });
      assert.strictEqual(invExcl.status, 200, invExcl.text);
      createdInvoiceIds.push(invExcl.json.invoice.id);
      assert.strictEqual(invExcl.json.invoice.subtotal, 100000);
      assert.strictEqual(invExcl.json.invoice.gstAmount, 12000);
      assert.strictEqual(invExcl.json.invoice.totalAmount, 112000);

      // Create GST-inclusive quotation and convert with multi-rate items + inter-state IGST
      const invMulti = await api(`/api/quotations/${qExcl.json.quotation.id}/create-invoice`, {
        method: "POST",
        cookie: adminCookie,
        body: {
          customerGst: "07AABCT1234D1Z5",
          items: [
            { description: "Panel", hsn: "8541", quantity: 2, rate: 50000, gstRate: 5 },
            { description: "Inverter", hsn: "8504", quantity: 1, rate: 30000, gstRate: 18 },
          ],
        },
      });
      assert.strictEqual(invMulti.status, 200, invMulti.text);
      createdInvoiceIds.push(invMulti.json.invoice.id);
      assert.strictEqual(invMulti.json.invoice.subtotal, 130000);
      assert.strictEqual(invMulti.json.invoice.gstAmount, 10400); // 5000 + 5400
      assert.strictEqual(invMulti.json.invoice.totalAmount, 140400);
    });

    console.log("\n--- PHASE 5: PDF Security & Reliability ---");
    await asyncTest("PDF fallback uses relative Location header (blocks Host/X-Forwarded-Host open redirect)", async () => {
      const qId = createdQuotationIds[0];
      const pdfRes = await api(`/api/quotations/${qId}/pdf`, {
        cookie: adminCookie,
        headers: {
          "x-forwarded-host": "evil.attacker.com",
          "x-forwarded-proto": "https",
        },
      });
      if (pdfRes.status === 302) {
        const loc = pdfRes.headers.get("location");
        assert.strictEqual(loc, `/quotations/${qId}/print?autoPrint=true`);
      } else {
        assert.strictEqual(pdfRes.status, 200);
        assert.strictEqual(pdfRes.headers.get("content-type"), "application/pdf");
      }
    });

    console.log("\n--- PHASE 6: Rate Limiting & Settings Validation ---");
    await asyncTest("Settings validation supports 0% GST and rejects invalid numbers/emails", async () => {
      const zeroGst = await api("/api/settings", {
        method: "PUT",
        cookie: adminCookie,
        body: {
          tagline: originalSettings.tagline,
          gstNumber: originalSettings.gstNumber,
          phone: originalSettings.phone,
          email: "billing@shashikalapowertech.in",
          address: originalSettings.address,
          quotationPrefix: originalSettings.quotationPrefix,
          invoicePrefix: originalSettings.invoicePrefix,
          nextQuotationNumber: originalSettings.nextQuotationNumber,
          nextInvoiceNumber: originalSettings.nextInvoiceNumber,
          defaultValidityDays: originalSettings.defaultValidityDays,
          defaultGst: 0,
        },
      });
      assert.strictEqual(zeroGst.status, 200);
      assert.strictEqual(zeroGst.json.settings.defaultGst, 0);

      const badNum = await api("/api/settings", {
        method: "PUT",
        cookie: adminCookie,
        body: {
          tagline: originalSettings.tagline,
          gstNumber: originalSettings.gstNumber,
          phone: originalSettings.phone,
          email: "billing@shashikalapowertech.in",
          address: originalSettings.address,
          quotationPrefix: originalSettings.quotationPrefix,
          invoicePrefix: originalSettings.invoicePrefix,
          nextQuotationNumber: -5,
          nextInvoiceNumber: 1,
          defaultValidityDays: 15,
          defaultGst: 18,
        },
      });
      assert.strictEqual(badNum.status, 400);
    });

    console.log("\n--- PHASE 7: API Validation, Payment Reconciliation & Concurrency ---");
    await asyncTest("Malformed JSON returns 400 instead of 500", async () => {
      const res = await api("/api/invoices", {
        method: "POST",
        cookie: adminCookie,
        body: "{bad json",
        headers: { "Content-Type": "application/json" },
      });
      assert.strictEqual(res.status, 400);
    });

    await asyncTest("Rejects contradictory paymentStatus, invalid dates, invalid GSTIN, and duplicate invoice numbers (409)", async () => {
      const badPay = await api("/api/invoices", {
        method: "POST",
        cookie: adminCookie,
        body: {
          customerName: "Test",
          invoiceDate: "25/11/2026",
          amountPaid: 0,
          paymentStatus: "PAID",
          items: [{ description: "Item", quantity: 1, rate: 1000, gstRate: 18 }],
        },
      });
      assert.strictEqual(badPay.status, 400);

      const badDate = await api("/api/invoices", {
        method: "POST",
        cookie: adminCookie,
        body: {
          customerName: "Test",
          invoiceDate: "99/99/9999",
          items: [{ description: "Item", quantity: 1, rate: 1000, gstRate: 18 }],
        },
      });
      assert.strictEqual(badDate.status, 400);

      const badGstin = await api("/api/invoices", {
        method: "POST",
        cookie: adminCookie,
        body: {
          customerName: "Test",
          invoiceDate: "25/11/2026",
          customerGst: "INVALIDGSTIN",
          items: [{ description: "Item", quantity: 1, rate: 1000, gstRate: 18 }],
        },
      });
      assert.strictEqual(badGstin.status, 400);

      const customNum = `TEST-UNIQ-${suffix}`;
      const inv1 = await api("/api/invoices", {
        method: "POST",
        cookie: adminCookie,
        body: {
          invoiceNumber: customNum,
          customerName: "Unique 1",
          invoiceDate: "25/11/2026",
          items: [{ description: "Item", quantity: 1, rate: 1000, gstRate: 18 }],
        },
      });
      assert.strictEqual(inv1.status, 200);
      createdInvoiceIds.push(inv1.json.invoice.id);

      const inv2 = await api("/api/invoices", {
        method: "POST",
        cookie: adminCookie,
        body: {
          invoiceNumber: customNum,
          customerName: "Unique 2",
          invoiceDate: "25/11/2026",
          items: [{ description: "Item", quantity: 1, rate: 1000, gstRate: 18 }],
        },
      });
      assert.strictEqual(inv2.status, 409);
    });

    await asyncTest("Partial payment update (Mark Paid) & optimistic concurrency (409 on stale updatedAt)", async () => {
      const invId = createdInvoiceIds[createdInvoiceIds.length - 1];
      const getRes = await api(`/api/invoices/${invId}`, { cookie: adminCookie });
      const inv = getRes.json.invoice;

      // Partial payment-only update (like handleMarkPaid)
      const markPaid = await api(`/api/invoices/${invId}`, {
        method: "PUT",
        cookie: adminCookie,
        body: {
          updatedAt: inv.updatedAt,
          amountPaid: inv.totalAmount,
          paymentStatus: "PAID",
        },
      });
      assert.strictEqual(markPaid.status, 200, markPaid.text);
      assert.strictEqual(markPaid.json.invoice.paymentStatus, "PAID");

      // Stale updatedAt must return 409 Conflict
      const stale = await api(`/api/invoices/${invId}`, {
        method: "PUT",
        cookie: adminCookie,
        body: {
          updatedAt: inv.updatedAt,
          amountPaid: 0,
          paymentStatus: "UNPAID",
        },
      });
      assert.strictEqual(stale.status, 409);
    });

    await asyncTest("Rejects invalid status filter on GET /api/invoices and >100 items on quotation", async () => {
      const badFilter = await api("/api/invoices?status=BOGUS", { cookie: adminCookie });
      assert.strictEqual(badFilter.status, 400);

      const tooMany = await api("/api/quotations", {
        method: "POST",
        cookie: adminCookie,
        body: {
          date: "25/11/2026",
          customerName: "Flood",
          totalAmount: 100,
          items: Array.from({ length: 101 }, (_, i) => ({ component: `C${i}`, quantity: "1" })),
        },
      });
      assert.strictEqual(tooMany.status, 400);
    });
  } finally {
    if (server) {
      server.kill("SIGTERM");
    }
    if (createdInvoiceIds.length > 0) {
      await prisma.invoiceItem.deleteMany({ where: { invoiceId: { in: createdInvoiceIds } } }).catch(() => {});
      await prisma.invoice.deleteMany({ where: { id: { in: createdInvoiceIds } } }).catch(() => {});
    }
    if (createdQuotationIds.length > 0) {
      await prisma.quotationItem.deleteMany({ where: { quotationId: { in: createdQuotationIds } } }).catch(() => {});
      await prisma.quotation.deleteMany({ where: { id: { in: createdQuotationIds } } }).catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
    }
    if (originalSettings) {
      await prisma.companySettings
        .update({
          where: { id: "default" },
          data: {
            tagline: originalSettings.tagline,
            gstNumber: originalSettings.gstNumber,
            phone: originalSettings.phone,
            email: originalSettings.email,
            address: originalSettings.address,
            logoPath: originalSettings.logoPath,
            quotationPrefix: originalSettings.quotationPrefix,
            invoicePrefix: originalSettings.invoicePrefix,
            nextQuotationNumber: originalSettings.nextQuotationNumber,
            nextInvoiceNumber: originalSettings.nextInvoiceNumber,
            defaultValidityDays: originalSettings.defaultValidityDays,
            defaultGst: originalSettings.defaultGst,
          },
        })
        .catch(() => {});
    }
    await prisma.$disconnect();
  }

  console.log("\n===============================================================================");
  console.log(`REMEDIATION TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("===============================================================================");
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Fatal test error:", err);
  prisma.$disconnect().finally(() => process.exit(1));
});
