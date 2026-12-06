"use client";

import { Loader2 } from "lucide-react";
import { Modal } from "@/components/ui/modal";

/**
 * "Are you sure?" in the app's own look, centered on the screen — in place
 * of the browser's window.confirm. Stays open while the action runs (its
 * button says so), and shows the action's error right here if it fails.
 * Render it beside whatever opened it, or inside that modal's content:
 * either way it's its own top-layer <dialog>, the newer one on top (Modal
 * keeps a stacked dialog's clicks and closing to itself).
 */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "Delete",
  confirmVariant = "danger",
  pendingLabel = "Deleting...",
  pending = false,
  error,
  className,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  confirmVariant?: "danger" | "primary";
  pendingLabel?: string;
  pending?: boolean;
  error?: string | null;
  className?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal open={open} onClose={onCancel} title={title} variant="centered" size="small" className={className}>
      <div className="flex flex-col gap-5">
        <p className="text-sm text-zinc-600">{message}</p>
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="cursor-pointer rounded border border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={pending}
            aria-busy={pending}
            className={`inline-flex items-center justify-center gap-2 cursor-pointer rounded px-4 py-2 text-sm font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-60 ${
              confirmVariant === "primary"
                ? "bg-zinc-900 hover:bg-zinc-800"
                : "bg-red-600 hover:bg-red-700"
            }`}
          >
            {pending && <Loader2 aria-hidden className="size-4 animate-spin" />}
            {pending ? pendingLabel : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}
