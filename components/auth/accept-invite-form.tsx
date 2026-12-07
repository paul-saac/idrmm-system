"use client";

import Link from "next/link";
import { RequiredMark } from "@/components/ui/required-mark";
import { useActionState, useId, useState, type UIEvent } from "react";
import { acceptInvitation } from "@/lib/auth/invitation-actions";
import type { AuthActionState } from "@/lib/auth/actions";
import { PasswordRequirements } from "./password-requirements";
import { getPasswordError, PASSWORD_MIN_LENGTH } from "@/lib/auth/password-policy";

export function AcceptInviteForm() {
  const [state, action, pending] = useActionState(acceptInvitation, {} as AuthActionState);
  const [hasReadTerms, setHasReadTerms] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const requirementsId = useId();
  const termsCheckboxId = useId();

  const passwordLocked = !hasReadTerms || !acceptedTerms;

  function handleTermsScroll(event: UIEvent<HTMLDivElement>) {
    if (hasReadTerms) return;
    const el = event.currentTarget;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 8) {
      setHasReadTerms(true);
    }
  }

  return (
    <form action={action} className="space-y-5">
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-zinc-900">
            Terms and Conditions<RequiredMark />
          </span>
          <span
            className={`text-[11px] font-medium ${
              hasReadTerms ? "text-emerald-700" : "text-zinc-400"
            }`}
          >
            {hasReadTerms ? "Read" : "Scroll to bottom to read"}
          </span>
        </div>

        <div
          onScroll={handleTermsScroll}
          tabIndex={0}
          aria-label="IDR M&M Terms and Conditions"
          className="max-h-44 space-y-3 overflow-y-auto rounded border border-zinc-200 bg-zinc-50 p-3.5 text-xs leading-relaxed text-zinc-600 focus:border-zinc-400 focus:outline-none"
        >
          <p className="text-[11px] text-zinc-500">
            Effective November 3, 2026 · Authorized system and AI use
          </p>
          <section className="space-y-1">
            <h3 className="font-semibold text-zinc-900">1. Authorized use</h3>
            <p>
              Use your assigned account only for authorized construction project work and within
              your role and project permissions. Protect your credentials, respect confidential
              records, and report suspected unauthorized access to your IDR M&amp;M administrator.
            </p>
          </section>
          <section className="space-y-1">
            <h3 className="font-semibold text-zinc-900">2. Limited AI purposes</h3>
            <p>
              Import with AI extracts supported tasks and planned resource costs from construction
              documents into an editable draft. AI Project Insights summarizes selected saved
              project information and provides recommendations for review. These features are not
              unrestricted chat services and do not authorize unrelated processing of personal
              information.
            </p>
          </section>
          <section className="space-y-1">
            <h3 className="font-semibold text-zinc-900">3. Review before relying on outputs</h3>
            <p>
              AI can misread documents, omit information, or suggest unsuitable actions. Check
              descriptions, quantities, units, amounts, and recommendations against the source and
              verified site records. Importing requires your confirmation before project records
              are created. AI does not approve documents, certify compliance, or make project
              decisions for you.
            </p>
            <p>
              Delay-risk ratings and completion forecasts are calculated by the system&apos;s
              defined rules. AI may explain those results; it does not replace the calculation or
              change planned dates. Forecasts are estimates, not completion guarantees.
            </p>
          </section>
          <section className="space-y-1">
            <h3 className="font-semibold text-zinc-900">4. Documents and personal information</h3>
            <p>
              Read the{" "}
              <Link
                href="/privacy"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-zinc-900 underline"
              >
                Privacy Notice
              </Link>{" "}
              before using AI. Use an authorized, redacted copy and remove information unnecessary
              for extraction. IDRMM does not automatically remove signatures or identify every
              personal detail. Do not upload information you are not authorized to share with the
              configured external AI service. You can cancel AI import and use manual task and cost
              entry.
            </p>
          </section>
          <section className="space-y-1">
            <h3 className="font-semibold text-zinc-900">5. Availability and reporting concerns</h3>
            <p>
              AI processing depends on an external service and may be unavailable or limited.
              Review saved records before retrying an operation and report incorrect results,
              access concerns, or suspected disclosures to your administrator. These terms do not
              remove applicable privacy rights or the company&apos;s data-protection
              responsibilities.
            </p>
          </section>
        </div>

        <label
          htmlFor={termsCheckboxId}
          className={`flex items-start gap-2.5 text-xs leading-snug ${
            hasReadTerms && !pending
              ? "cursor-pointer text-zinc-800"
              : "cursor-not-allowed select-none text-zinc-400"
          }`}
        >
          <input
            id={termsCheckboxId}
            name="acceptedTerms"
            type="checkbox"
            checked={acceptedTerms}
            disabled={!hasReadTerms || pending}
            onChange={(event) => {
              if (!hasReadTerms) return;
              setAcceptedTerms(event.target.checked);
            }}
            className="mt-0.5 size-4 shrink-0 cursor-pointer accent-zinc-900 disabled:cursor-not-allowed disabled:opacity-50"
          />
          <span>
            I have read and agree to the IDR M&amp;M{" "}
            <Link
              href="/terms"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-zinc-900"
            >
              Terms and Conditions
            </Link>{" "}
            and{" "}
            <Link
              href="/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-zinc-900"
            >
              Privacy Notice
            </Link>
            .
          </span>
        </label>

        {passwordLocked && (
          <p className="text-xs text-zinc-500">
            {!hasReadTerms
              ? "Please scroll to the bottom of the Terms and Conditions to continue."
              : "Check the box above to unlock password setup."}
          </p>
        )}
      </div>

      <label className="flex flex-col gap-2 text-sm font-medium">
        <span className={passwordLocked ? "text-zinc-400" : "text-zinc-900"}>
          Password<RequiredMark />
        </span>
        <input
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN_LENGTH}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          aria-describedby={requirementsId}
          disabled={pending || passwordLocked}
          className="rounded border border-zinc-200 px-3 py-2.5 outline-none focus:border-zinc-500 disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-400"
        />
      </label>

      <PasswordRequirements password={password} id={requirementsId} />

      <label className="flex flex-col gap-2 text-sm font-medium">
        <span className={passwordLocked ? "text-zinc-400" : "text-zinc-900"}>
          Confirm password<RequiredMark />
        </span>
        <input
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN_LENGTH}
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
          disabled={pending || passwordLocked}
          className="rounded border border-zinc-200 px-3 py-2.5 outline-none focus:border-zinc-500 disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-400"
        />
      </label>

      {confirmPassword && password !== confirmPassword && (
        <p role="alert" className="text-xs text-red-600">
          Passwords do not match.
        </p>
      )}
      {state.error && (
        <p role="alert" className="text-sm text-red-600">
          {state.error}
        </p>
      )}

      <button
        disabled={
          pending ||
          passwordLocked ||
          Boolean(getPasswordError(password)) ||
          password !== confirmPassword
        }
        className="w-full cursor-pointer rounded bg-zinc-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {pending ? "Setting up..." : "Complete account setup"}
      </button>
    </form>
  );
}
