const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");

const prisma = new PrismaClient();

async function main() {
  console.log("Seeding initial data...");

  // Seed default company settings
  const existingSettings = await prisma.companySettings.findUnique({
    where: { id: "default" },
  });

  if (!existingSettings) {
    await prisma.companySettings.create({
      data: {
        id: "default",
        companyName: "SHASHIKALA POWER TECH",
        displayName: "SHASHIKALA POWER TECH",
        tagline: "SOLAR & ENERGY SOLUTIONS",
        gstNumber: "27AJRPN3091N1ZE",
        phone: "+91 95271 61595",
        email: "contact@shashikalapowertech.in",
        address: "Plot No. 80, Shivaji Colony, Behind Nasare Hall, Hudkeshwar Road, Nagpur-440034",
        logoPath: "/logo.png",
        quotationPrefix: "QT-",
        invoicePrefix: "INV-",
        nextQuotationNumber: 1,
        nextInvoiceNumber: 1,
        defaultValidityDays: 15,
        defaultGst: 18.0,
        accountName: "SHASHIKALA POWER TECH",
        accountNumber: "0058107040000460",
        ifscCode: "MSCI0082056",
        bankName: "Maharashtra State Co-operative Bank",
        branch: "Nagpur Branch",
        upiId: "",
      },
    });
  } else {
    await prisma.companySettings.update({
      where: { id: "default" },
      data: {
        companyName: "SHASHIKALA POWER TECH",
        displayName: "SHASHIKALA POWER TECH",
        accountName: "SHASHIKALA POWER TECH",
      },
    });
  }

  if (
    existingSettings &&
    (!existingSettings.email ||
      existingSettings.email.includes("gmail") ||
      existingSettings.email !== "contact@shashikalapowertech.in")
  ) {
    await prisma.companySettings.update({
      where: { id: "default" },
      data: { email: "contact@shashikalapowertech.in" },
    });
    console.log("Updated CompanySettings email to contact@shashikalapowertech.in");
  }

  // Seed default admin user: nitin / admin123 (with mustChangePassword: true)
  const existingAdmin = await prisma.user.findUnique({
    where: { username: "nitin" },
  });

  if (!existingAdmin) {
    const passwordHash = await bcrypt.hash("admin123", 10);
    await prisma.user.create({
      data: {
        name: "Nitin Nagpure",
        username: "nitin",
        passwordHash,
        role: "ADMIN",
        mustChangePassword: true,
      },
    });
    console.log("Admin user 'nitin' seeded with temporary password 'admin123' (mustChangePassword=true).");
  }

  console.log("Seeding completed successfully.");
}

main()
  .catch((e) => {
    console.error("Error seeding database:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
