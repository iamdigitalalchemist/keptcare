import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/admin";
import { normalizePhone } from "@/lib/twilio";
import { renderTemplate } from "@/lib/render-template";
import { emailUnsubscribeFooter, withSmsOptOut } from "@/lib/opt-out";
import {
  type Channel,
  type SendResult,
  sendSendexaEmail,
  sendSendexaSms,
  sendSendexaWhatsAppTemplate,
  textToHtml,
  SendexaError,
} from "@/lib/sendexa";

export const CHANNEL_LABEL = { sms: "SMS", whatsapp: "WhatsApp", email: "email" } as const;

export interface DeliverInput {
  organisationId: string;
  practiceName: string;
  practiceEmail: string | null;
  channel: Channel;
  patient: { id: string; first_name: string; last_name: string; phone: string | null; email: string | null };
  /** Free-form text (sms / email). Ignored when a template is given. */
  message?: string;
  subject?: string;
  template?: { name: string; channel: string; subject: string | null; body: string; variables: string[] | null } | null;
  variables?: Record<string, string>;
  /** Campaigns and automations: SMS gets "Reply STOP to opt out". */
  marketing?: boolean;
}

export type DeliverOutcome =
  | { ok: true; result: SendResult; logId: string | null }
  /** `retryable`: the provider failed, not our input. */
  | { ok: false; error: string; status: number; retryable: boolean };

/**
 * Render, send through Sendexa, and record in communication_logs. Callers
 * check permission, plan, consent and caps first; this checks the contact
 * details and template, and adds the opt-out footer / line.
 */
export async function deliverMessage(input: DeliverInput): Promise<DeliverOutcome> {
  const { channel, patient, template } = input;
  const label = CHANNEL_LABEL[channel];
  const fail = (error: string, status: number, retryable = false): DeliverOutcome => ({ ok: false, error, status, retryable });

  const phone = channel === "email" ? null : normalizePhone(patient.phone ?? "");
  const email = channel === "email" ? (patient.email ?? "").trim() : null;
  if (channel !== "email" && !phone) return fail("Patient has no valid phone number", 422);
  if (channel === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email!)) return fail("Patient has no valid email address", 422);
  if (channel === "whatsapp" && !template) return fail("WhatsApp messages must use an approved template", 400);
  if (template && template.channel !== channel) return fail(`Template is not a ${label} template`, 400);

  const vars: Record<string, string> = {
    patient_name: `${patient.first_name} ${patient.last_name}`.trim(),
    first_name: patient.first_name,
    last_name: patient.last_name,
    practice_name: input.practiceName,
    ...input.variables,
  };

  let text = input.message ?? "";
  let subject = input.subject?.trim() || (channel === "email" ? `Message from ${input.practiceName}` : label);
  if (template) {
    text = renderTemplate(template.body, vars);
    subject = channel === "email" && template.subject ? renderTemplate(template.subject, vars) : template.name;
  }
  if (!text.trim()) return fail("Message is empty", 400);
  if (channel === "sms" && input.marketing) text = withSmsOptOut(text);

  let result: SendResult;
  try {
    if (channel === "sms") {
      result = await sendSendexaSms({ to: phone!, text });
    } else if (channel === "whatsapp") {
      result = await sendSendexaWhatsAppTemplate({
        to: phone!,
        templateName: template!.name,
        params: (template!.variables ?? []).map((name) => vars[name] ?? ""),
      });
    } else {
      const footer = emailUnsubscribeFooter(patient.id, input.practiceName);
      result = await sendSendexaEmail({
        to: email!,
        subject,
        html: textToHtml(text) + footer.html,
        text: text + footer.text,
        // Patients see the practice, and replies go to the practice, not to our no-reply address.
        fromName: `${input.practiceName} via KeptCare`,
        replyTo: input.practiceEmail?.trim() || undefined,
      });
    }
  } catch (err) {
    console.error(`[sendexa] ${channel} send failed`, { patientId: patient.id, err });
    const message = err instanceof SendexaError ? err.message : `Failed to send ${label}`;
    const retryable = !(err instanceof SendexaError) || err.httpStatus >= 500 || err.httpStatus === 429;
    return fail(message, 502, retryable);
  }

  const { data: log, error: logErr } = await supabaseAdmin
    .from("communication_logs")
    .insert({
      organisation_id: input.organisationId,
      patient_id: patient.id,
      channel,
      subject,
      body: text,
      status: "sent",
      sent_at: new Date().toISOString(),
      provider_message_sid: result.id,
    })
    .select("id")
    .single();
  if (logErr) {
    // The message went out; a logging failure shouldn't read as a send failure.
    console.error("[sendexa] failed to write communication log", logErr);
  }

  return { ok: true, result, logId: log?.id ?? null };
}
