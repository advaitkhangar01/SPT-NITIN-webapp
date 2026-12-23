import { calculateInvoiceGst, round2 } from "./gst";

export interface ValidationResult<T> {
  success: boolean;
  data?: T;
  error?: string;
}

export interface ValidatedInvoiceItem {
  sortOrder: number;
  description: string;
  hsn?: string;
  quantity: number;
  rate: number;
  gstRate: number;
  amount: number;
}

export interface ValidatedInvoiceInput {
  invoiceNumber?: string;
  quotationId?: string | null;
  invoiceDate: string;
  dueDate: string;
  customerName: string;
  customerAddress: string;
  customerMobile: string;
  customerGst: string;
  subtotal: number;
  gstAmount: number;
  discount: number;
  totalAmount: number;
  amountPaid: number;
  paymentStatus: string;
  paymentMethod: string;
  notes: string;
  accountName?: string;
  bankName?: string;
  accountNumber?: string;
  ifscCode?: string;
  branch?: string;
  upiId?: string;
  items: ValidatedInvoiceItem[];
}

const VALID_PAYMENT_STATUSES = ["UNPAID", "PARTIALLY PAID", "PAID"] as const;
const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z]{1}[A-Z\d]{1}Z[A-Z\d]{1}$/;

/**
 * Validates DD/MM/YYYY or YYYY-MM-DD calendar dates.
 */
export function isValidDateString(value: string): boolean {
  const trimmed = value.trim();
  let day: number;
  let month: number;
  let year: number;

  const dmy = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(trimmed);
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);

  if (dmy) {
    day = parseInt(dmy[1], 10);
    month = parseInt(dmy[2], 10);
    year = parseInt(dmy[3], 10);
  } else if (ymd) {
    year = parseInt(ymd[1], 10);
    month = parseInt(ymd[2], 10);
    day = parseInt(ymd[3], 10);
  } else {
    return false;
  }

  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }

  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Reconciles `amountPaid`, `totalAmount`, and optional `requestedStatus`.
 * Rejects contradictory payment statuses.
 */
export function reconcilePaymentStatus(
  amountPaid: number,
  totalAmount: number,
  requestedStatus?: unknown
): { success: true; status: string } | { success: false; error: string } {
  const paid = round2(amountPaid);
  const total = round2(totalAmount);

  if (requestedStatus !== undefined && requestedStatus !== null && requestedStatus !== "") {
    if (
      typeof requestedStatus !== "string" ||
      !VALID_PAYMENT_STATUSES.includes(requestedStatus as (typeof VALID_PAYMENT_STATUSES)[number])
    ) {
      return {
        success: false,
        error: `Invalid payment status. Allowed values: ${VALID_PAYMENT_STATUSES.join(", ")}`,
      };
    }

    if (total === 0) {
      if (requestedStatus === "PARTIALLY PAID") {
        return {
          success: false,
          error: "A zero-total invoice cannot have status PARTIALLY PAID",
        };
      }
      return { success: true, status: requestedStatus };
    }

    if (paid === 0 && requestedStatus !== "UNPAID") {
      return {
        success: false,
        error: `Payment status cannot be ${requestedStatus} when amount paid is 0`,
      };
    }
    if (paid > 0 && paid < total && requestedStatus !== "PARTIALLY PAID") {
      return {
        success: false,
        error: `Payment status must be PARTIALLY PAID when amount paid (${paid}) is less than total (${total})`,
      };
    }
    if (paid >= total && requestedStatus !== "PAID") {
      return {
        success: false,
        error: `Payment status must be PAID when amount paid (${paid}) covers total (${total})`,
      };
    }
    return { success: true, status: requestedStatus };
  }

  if (total > 0 && paid >= total) return { success: true, status: "PAID" };
  if (paid > 0) return { success: true, status: "PARTIALLY PAID" };
  return { success: true, status: "UNPAID" };
}

export function validateInvoicePayload(body: any): ValidationResult<ValidatedInvoiceInput> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { success: false, error: "Invalid request payload" };
  }

  let invoiceNumber: string | undefined = undefined;
  if (body.invoiceNumber !== undefined && body.invoiceNumber !== null) {
    if (typeof body.invoiceNumber !== "string") {
      return { success: false, error: "Invoice number must be a text value" };
    }
    invoiceNumber = body.invoiceNumber.trim();
    if (!invoiceNumber) {
      return { success: false, error: "Invoice number cannot be empty" };
    }
    if (invoiceNumber.length > 50) {
      return { success: false, error: "Invoice number cannot exceed 50 characters" };
    }
    if (/[\r\n\x00-\x1f\x7f]/.test(invoiceNumber)) {
      return { success: false, error: "Invoice number contains invalid control characters" };
    }
  }

  const customerName = typeof body.customerName === "string" ? body.customerName.trim() : "";
  if (!customerName) {
    return { success: false, error: "Customer name is required" };
  }
  if (customerName.length > 200) {
    return { success: false, error: "Customer name cannot exceed 200 characters" };
  }

  const customerAddress = typeof body.customerAddress === "string" ? body.customerAddress.trim() : "";
  if (customerAddress.length > 500) {
    return { success: false, error: "Customer address cannot exceed 500 characters" };
  }

  const customerMobile = typeof body.customerMobile === "string" ? body.customerMobile.trim() : "";
  if (customerMobile.length > 30) {
    return { success: false, error: "Contact number cannot exceed 30 characters" };
  }
  if (customerMobile && !/^[0-9+\-\s(),/]+$/.test(customerMobile)) {
    return { success: false, error: "Contact number contains invalid characters" };
  }

  const customerGst = typeof body.customerGst === "string" ? body.customerGst.trim().toUpperCase() : "";
  if (customerGst && !GSTIN_REGEX.test(customerGst)) {
    return { success: false, error: "Customer GSTIN format is invalid (expected 15-character GSTIN)" };
  }

  const invoiceDate = typeof body.invoiceDate === "string" ? body.invoiceDate.trim() : "";
  if (!invoiceDate) {
    return { success: false, error: "Invoice date is required" };
  }
  if (!isValidDateString(invoiceDate)) {
    return { success: false, error: "Invoice date must be a valid date (DD/MM/YYYY or YYYY-MM-DD)" };
  }

  const dueDate = typeof body.dueDate === "string" && body.dueDate.trim() ? body.dueDate.trim() : invoiceDate;
  if (!isValidDateString(dueDate)) {
    return { success: false, error: "Due date must be a valid date (DD/MM/YYYY or YYYY-MM-DD)" };
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return { success: false, error: "At least one item is required in the invoice" };
  }

  if (body.items.length > 100) {
    return { success: false, error: "An invoice cannot have more than 100 items" };
  }

  const validatedItems: ValidatedInvoiceItem[] = [];
  let calculatedSubtotal = 0;

  for (let i = 0; i < body.items.length; i++) {
    const it = body.items[i];
    if (!it || typeof it !== "object") {
      return { success: false, error: `Item #${i + 1} is invalid` };
    }

    const description = typeof it.description === "string" ? it.description.trim() : "";
    if (!description) {
      return { success: false, error: `Item #${i + 1}: Description is required` };
    }
    if (description.length > 500) {
      return { success: false, error: `Item #${i + 1}: Description cannot exceed 500 characters` };
    }

    const quantity = Number(it.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return { success: false, error: `Item #${i + 1}: Quantity must be greater than zero` };
    }

    const rate = Number(it.rate);
    if (!Number.isFinite(rate) || rate < 0) {
      return { success: false, error: `Item #${i + 1}: Rate must be a non-negative number` };
    }

    const gstRate = Number(it.gstRate);
    if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 100) {
      return { success: false, error: `Item #${i + 1}: GST rate must be between 0% and 100%` };
    }

    const amount = round2(quantity * rate);
    const hsn = typeof it.hsn === "string" ? it.hsn.trim() : undefined;
    if (hsn && hsn.length > 20) {
      return { success: false, error: `Item #${i + 1}: HSN code cannot exceed 20 characters` };
    }

    calculatedSubtotal = round2(calculatedSubtotal + amount);

    validatedItems.push({
      sortOrder: i,
      description,
      hsn: hsn || undefined,
      quantity,
      rate,
      gstRate,
      amount,
    });
  }

  let discount = 0;
  if (body.discount !== undefined && body.discount !== null && body.discount !== "") {
    const rawDiscount = Number(body.discount);
    if (!Number.isFinite(rawDiscount) || rawDiscount < 0) {
      return { success: false, error: "Discount must be a non-negative number" };
    }
    discount = round2(rawDiscount);
  }

  const isInterState = typeof body.isInterState === "boolean" ? body.isInterState : undefined;

  // Authoritative product-wise calculation
  const gstCalc = calculateInvoiceGst(validatedItems, {
    customerGst,
    discount,
    isInterState,
  });

  const subtotal = gstCalc.subtotal;
  const gstAmount = gstCalc.totalGst;

  if (discount > subtotal) {
    return { success: false, error: "Discount cannot exceed subtotal amount" };
  }

  // Preserve whole-rupee rounding or exact 2-decimal total
  let totalAmount = gstCalc.totalAmount;
  if (Number.isFinite(Number(body.totalAmount))) {
    const candidate = round2(Number(body.totalAmount));
    if (candidate === gstCalc.totalAmount || candidate === gstCalc.roundedTotalAmount) {
      totalAmount = candidate;
    }
  }

  let amountPaid = 0;
  if (body.amountPaid !== undefined && body.amountPaid !== null && body.amountPaid !== "") {
    const rawPaid = Number(body.amountPaid);
    if (!Number.isFinite(rawPaid) || rawPaid < 0) {
      return { success: false, error: "Amount paid must be a non-negative number" };
    }
    amountPaid = round2(rawPaid);
  }

  if (amountPaid > totalAmount) {
    return { success: false, error: "Amount paid cannot exceed total invoice amount" };
  }

  const paymentReconciliation = reconcilePaymentStatus(
    amountPaid,
    totalAmount,
    body.paymentStatus
  );
  if (!paymentReconciliation.success) {
    return { success: false, error: paymentReconciliation.error };
  }

  const notes = typeof body.notes === "string" ? body.notes.trim() : "";
  if (notes.length > 2000) {
    return { success: false, error: "Notes cannot exceed 2000 characters" };
  }

  return {
    success: true,
    data: {
      invoiceNumber,
      quotationId: typeof body.quotationId === "string" ? body.quotationId : null,
      invoiceDate,
      dueDate,
      customerName,
      customerAddress,
      customerMobile,
      customerGst,
      subtotal,
      gstAmount,
      discount,
      totalAmount,
      amountPaid,
      paymentStatus: paymentReconciliation.status,
      paymentMethod: typeof body.paymentMethod === "string" && body.paymentMethod.trim() ? body.paymentMethod.trim().slice(0, 50) : "Bank Transfer",
      notes,
      accountName: typeof body.accountName === "string" ? body.accountName.trim().slice(0, 150) : undefined,
      bankName: typeof body.bankName === "string" ? body.bankName.trim().slice(0, 150) : undefined,
      accountNumber: typeof body.accountNumber === "string" ? body.accountNumber.trim().slice(0, 40) : undefined,
      ifscCode: typeof body.ifscCode === "string" ? body.ifscCode.trim().slice(0, 20) : undefined,
      branch: typeof body.branch === "string" ? body.branch.trim().slice(0, 100) : undefined,
      upiId: typeof body.upiId === "string" ? body.upiId.trim().slice(0, 100) : undefined,
      items: validatedItems,
    },
  };
}

export interface ValidatedQuotationItem {
  sortOrder: number;
  component: string;
  specification: string;
  brandModel: string;
  quantity: string;
}

export interface ValidatedQuotationInput {
  date: string;
  customerName: string;
  customerAddress: string;
  customerMobile: string;
  proposedSystem: string;
  connectionType: string;
  systemCapacity: string;
  estimatedGeneration: string;
  validityDays: number;
  totalAmount: number;
  gstInclusive: boolean;
  investmentNote: string;
  showDocumentsRequired?: boolean;
  showBankDetails?: boolean;
  bankName?: string;
  accountNumber?: string;
  ifscCode?: string;
  branch?: string;
  accountName?: string;
  items: ValidatedQuotationItem[];
}

export function validateQuotationPayload(body: any): ValidationResult<ValidatedQuotationInput> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { success: false, error: "Invalid request payload" };
  }

  const customerName = typeof body.customerName === "string" ? body.customerName.trim() : "";
  if (!customerName) {
    return { success: false, error: "Customer name is required" };
  }
  if (customerName.length > 200) {
    return { success: false, error: "Customer name cannot exceed 200 characters" };
  }

  const customerAddress = typeof body.customerAddress === "string" ? body.customerAddress.trim() : "";
  if (customerAddress.length > 500) {
    return { success: false, error: "Customer address cannot exceed 500 characters" };
  }

  const customerMobile = typeof body.customerMobile === "string" ? body.customerMobile.trim() : "";
  if (customerMobile.length > 30) {
    return { success: false, error: "Contact number cannot exceed 30 characters" };
  }
  if (customerMobile && !/^[0-9+\-\s(),/]+$/.test(customerMobile)) {
    return { success: false, error: "Contact number contains invalid characters" };
  }

  const date = typeof body.date === "string" ? body.date.trim() : "";
  if (!date) {
    return { success: false, error: "Quotation date is required" };
  }
  if (!isValidDateString(date)) {
    return { success: false, error: "Quotation date must be a valid date (DD/MM/YYYY or YYYY-MM-DD)" };
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return { success: false, error: "At least one component item is required in the quotation" };
  }
  if (body.items.length > 100) {
    return { success: false, error: "A quotation cannot have more than 100 items" };
  }

  const validatedItems: ValidatedQuotationItem[] = [];
  for (let i = 0; i < body.items.length; i++) {
    const it = body.items[i];
    if (!it || typeof it !== "object") {
      return { success: false, error: `Item #${i + 1} is invalid` };
    }

    const component = typeof it.component === "string" ? it.component.trim() : "";
    if (!component) {
      return { success: false, error: `Item #${i + 1}: Component name is required` };
    }
    if (component.length > 200) {
      return { success: false, error: `Item #${i + 1}: Component name cannot exceed 200 characters` };
    }

    const specification = typeof it.specification === "string" ? it.specification.trim() : "";
    if (specification.length > 500) {
      return { success: false, error: `Item #${i + 1}: Specification cannot exceed 500 characters` };
    }

    const brandModel = typeof it.brandModel === "string" ? it.brandModel.trim() : "";
    if (brandModel.length > 150) {
      return { success: false, error: `Item #${i + 1}: Brand/Model cannot exceed 150 characters` };
    }

    const quantity = typeof it.quantity === "string" ? it.quantity.trim() : String(it.quantity || "1");
    if (quantity.length > 100) {
      return { success: false, error: `Item #${i + 1}: Quantity cannot exceed 100 characters` };
    }

    validatedItems.push({
      sortOrder: i,
      component,
      specification,
      brandModel,
      quantity,
    });
  }

  let validityDays = 15;
  if (body.validityDays !== undefined && body.validityDays !== null && body.validityDays !== "") {
    const parsedValidity = Number(body.validityDays);
    if (!Number.isInteger(parsedValidity) || parsedValidity < 1 || parsedValidity > 365) {
      return { success: false, error: "Validity days must be an integer between 1 and 365" };
    }
    validityDays = parsedValidity;
  }

  const totalAmount = Number(body.totalAmount);
  if (!Number.isFinite(totalAmount) || totalAmount < 0) {
    return { success: false, error: "Total amount must be a non-negative number" };
  }

  const proposedSystem =
    typeof body.proposedSystem === "string" && body.proposedSystem.trim()
      ? body.proposedSystem.trim()
      : "On-Grid Rooftop Solar";
  if (proposedSystem.length > 150) {
    return { success: false, error: "Proposed system cannot exceed 150 characters" };
  }

  const connectionType =
    typeof body.connectionType === "string" && body.connectionType.trim()
      ? body.connectionType.trim()
      : "LT 1-Phase Grid Connected";
  if (connectionType.length > 150) {
    return { success: false, error: "Connection type cannot exceed 150 characters" };
  }

  const systemCapacity =
    typeof body.systemCapacity === "string"
      ? body.systemCapacity.trim()
      : String(body.systemCapacity || "3.00 kW");
  if (systemCapacity.length > 100) {
    return { success: false, error: "System capacity cannot exceed 100 characters" };
  }

  const estimatedGeneration =
    typeof body.estimatedGeneration === "string"
      ? body.estimatedGeneration.trim()
      : String(body.estimatedGeneration || "360-400 Units / Month");
  if (estimatedGeneration.length > 150) {
    return { success: false, error: "Estimated generation cannot exceed 150 characters" };
  }

  const investmentNote =
    typeof body.investmentNote === "string" && body.investmentNote.trim()
      ? body.investmentNote.trim()
      : "Includes all materials, transport, installation & net-metering support.";
  if (investmentNote.length > 1000) {
    return { success: false, error: "Investment note cannot exceed 1000 characters" };
  }

  return {
    success: true,
    data: {
      date,
      customerName,
      customerAddress,
      customerMobile,
      proposedSystem,
      connectionType,
      systemCapacity,
      estimatedGeneration,
      validityDays,
      totalAmount: Math.round(totalAmount * 100) / 100,
      gstInclusive: body.gstInclusive ?? true,
      investmentNote,
      showDocumentsRequired: body.showDocumentsRequired !== false,
      showBankDetails: body.showBankDetails !== false,
      bankName: typeof body.bankName === "string" ? body.bankName.trim().slice(0, 150) : undefined,
      accountNumber: typeof body.accountNumber === "string" ? body.accountNumber.trim().slice(0, 40) : undefined,
      ifscCode: typeof body.ifscCode === "string" ? body.ifscCode.trim().toUpperCase().slice(0, 20) : undefined,
      branch: typeof body.branch === "string" ? body.branch.trim().slice(0, 100) : undefined,
      accountName: typeof body.accountName === "string" ? body.accountName.trim().slice(0, 150) : undefined,
      items: validatedItems,
    },
  };
}
