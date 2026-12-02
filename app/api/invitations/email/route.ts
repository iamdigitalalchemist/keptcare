import crypto from "crypto";
import { NextResponse } from "next/server";
import { getAuthedOrg } from "@/lib/api-auth";
import { supabaseAdmin } from "@/integrations/supabase/admin";
import { inviteEmailContent } from "@/lib/invite-email";
import { missingSendexaEnv, sendSendexaEmail, SendexaError, textToHtml } from "@/lib/sendexa";

export const runtime = "nodejs";

// POST /api/invitations/email  { token } — emails a team invitation (#15).
// The invitation itself is created by the create_organisation_invitation RPC
// (which checks users.manage); this route looks it up by token hash, re-checks
// the permission, and sends the accept link.
export async function POST(req: Request) {
  const authed = await getAuthedOrg(req);
  if (!authed) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { token } = (await req.json().catch(() => ({}))) as { token?: string };
  if (!token) return NextResponse.json({ error: "token is required" }, { status: 400 });

  if (missingSendexaEnv("email").length) {
    return NextResponse.json({ error: "Email is not configured" }, { status: 500 });
  }

  const [permissionRes, inviteRes, inviterRes] = await Promise.all([
    supabaseAdmin.rpc("has_org_permission", {
      _organisation_id: authed.organisationId,
      _permission_key: "users.manage",
      _user_id: authed.userId,
    }),
    supabaseAdmin
      .from("organisation_invitations")
      .select("email, expires_at, accepted_at, revoked_at, organisation_roles(name)")
      .eq("token_hash", crypto.createHash("sha256").update(token).digest("hex"))
      .eq("organisation_id", authed.organisationId)
      .maybeSingle(),
    supabaseAdmin.auth.admin.getUserById(authed.userId),
  ]);

  if (permissionRes.error || permissionRes.data !== true) {
    return NextResponse.json({ error: "You don't have permission to invite users" }, { status: 403 });
  }
  const invite = inviteRes.data;
  if (inviteRes.error || !invite) {
    return NextResponse.json({ error: "Invitation not found" }, { status: 404 });
  }
  if (invite.accepted_at || invite.revoked_at || new Date(invite.expires_at) < new Date()) {
    return NextResponse.json({ error: "Invitation is no longer valid" }, { status: 409 });
  }

  const appUrl = (process.env.NEXT_PUBLIC_APP_URL || new URL(req.url).origin).replace(/\/$/, "");
  const inviterEmail = inviterRes.data.user?.email ?? null;
  const { subject, text } = inviteEmailContent({
    practiceName: authed.organisationName,
    inviterEmail,
    roleName: (invite as { organisation_roles?: { name?: string } | null }).organisation_roles?.name ?? null,
    expiresAt: invite.expires_at,
    link: `${appUrl}/accept-invite?token=${encodeURIComponent(token)}`,
  });

  try {
    await sendSendexaEmail({
      to: invite.email,
      subject,
      text,
      html: textToHtml(text),
      fromName: "KeptCare",
      replyTo: inviterEmail ?? undefined,
    });
  } catch (err) {
    console.error("[invitations] email failed", { err });
    const message = err instanceof SendexaError ? err.message : "Failed to send invitation email";
    return NextResponse.json({ error: message }, { status: 502 });
  }

  return NextResponse.json({ sent: true });
}
