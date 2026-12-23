/**
 * Idempotent ownership backfill script.
 * Maps historical `createdBy` display strings on Quotations and Invoices
 * to `createdById` ONLY when `createdBy` uniquely matches a single User
 * (by username first, then by exact name). Ambiguous or unknown creators
 * are left with `createdById = null` so ownership is never misassigned.
 */
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

async function resolveUniqueUserId(createdBy, users) {
  if (!createdBy || typeof createdBy !== "string") return null;
  const trimmed = createdBy.trim();
  if (!trimmed) return null;

  const byUsername = users.filter((u) => u.username === trimmed.toLowerCase());
  if (byUsername.length === 1) return byUsername[0].id;

  const byName = users.filter((u) => u.name === trimmed);
  if (byName.length === 1) return byName[0].id;

  return null;
}

async function backfillOwnership(client = prisma) {
  const users = await client.user.findMany({
    select: { id: true, name: true, username: true },
  });

  const quotations = await client.quotation.findMany({
    where: { createdById: null },
    select: { id: true, createdBy: true },
  });

  let qUpdated = 0;
  let qSkipped = 0;
  for (const q of quotations) {
    const uid = await resolveUniqueUserId(q.createdBy, users);
    if (uid) {
      await client.quotation.update({
        where: { id: q.id },
        data: { createdById: uid },
      });
      qUpdated++;
    } else {
      qSkipped++;
    }
  }

  const invoices = await client.invoice.findMany({
    where: { createdById: null },
    select: { id: true, createdBy: true },
  });

  let iUpdated = 0;
  let iSkipped = 0;
  for (const inv of invoices) {
    const uid = await resolveUniqueUserId(inv.createdBy, users);
    if (uid) {
      await client.invoice.update({
        where: { id: inv.id },
        data: { createdById: uid },
      });
      iUpdated++;
    } else {
      iSkipped++;
    }
  }

  return { qUpdated, qSkipped, iUpdated, iSkipped };
}

if (require.main === module) {
  backfillOwnership()
    .then((res) => {
      console.log("Ownership backfill complete:", res);
      return prisma.$disconnect();
    })
    .catch((err) => {
      console.error("Ownership backfill failed:", err);
      prisma.$disconnect().finally(() => process.exit(1));
    });
}

module.exports = { backfillOwnership, resolveUniqueUserId };
