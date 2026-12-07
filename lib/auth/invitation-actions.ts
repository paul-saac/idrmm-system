"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { roleHome } from "./roles";
import type { AuthActionState } from "./actions";
import { saveSetupPassword } from "./save-setup-password";
import { getPasswordError } from "./password-policy";

export async function acceptInvitation(_state: AuthActionState, form: FormData): Promise<AuthActionState> {
  if (form.get("acceptedTerms") !== "on") {
    return { error: "You must read and agree to the Terms and Conditions before setting your password." };
  }
  const password = String(form.get("password") ?? "");
  const passwordError = getPasswordError(password);
  if (passwordError) return { error: passwordError };
  if (password !== form.get("confirmPassword")) return { error: "Passwords do not match." };
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { error: "Your invitation session expired. Open your invitation again, or ask your administrator for a password setup link." };
  const { data: profile } = await client.from("profiles").select("role,status,invitation_pending").eq("id", user.id).single();
  if (!profile || profile.status !== "active") return { error: "This account is unavailable. Contact your administrator." };
  if (!profile.invitation_pending) redirect(roleHome(profile.role));
  const result = await saveSetupPassword(password);
  if (result.error) return { error: result.error };
  redirect(roleHome(result.role));
}
