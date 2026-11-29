export type PurchaseAttachment = { name: string; url: string; path: string; type: string; size: number };

export const PURCHASE_ATTACHMENT_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
export const PURCHASE_ATTACHMENT_MAX_COUNT = 10;
export const PURCHASE_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
// Leave room for fields and multipart overhead under the existing 20 MB action limit.
export const PURCHASE_UPLOAD_MAX_BYTES = 18 * 1024 * 1024;

export function purchaseFileError(files: readonly Pick<File, "type" | "size">[]): string | null {
  if (files.length > PURCHASE_ATTACHMENT_MAX_COUNT) return "Attach up to 10 files per material item.";
  for (const file of files) {
    if (!PURCHASE_ATTACHMENT_TYPES.includes(file.type)) return "Use JPG, PNG, WebP, or PDF attachments.";
    if (file.size <= 0 || file.size > PURCHASE_ATTACHMENT_MAX_BYTES) return "Each attachment must be between 1 byte and 10 MB.";
  }
  return null;
}

/** Old purchase records keep their original attachment until new metadata is available. */
export function purchaseAttachments(purchase: {
  attachments?: PurchaseAttachment[] | null; receipt_url?: string | null; receipt_path?: string | null;
}): PurchaseAttachment[] {
  const files = purchase.attachments?.filter(file => file.url) ?? [];
  if (files.length) return files;
  return purchase.receipt_url ? [{ name: "Purchase attachment", url: purchase.receipt_url, path: purchase.receipt_path ?? "", type: "", size: 0 }] : [];
}
