import { PLAN_NAMES, PLAN_PRICES_ZAR, type Tier } from "@/lib/payfast";

export type BillingEmail =
  | { kind: "trial_ending"; trialEndsAt: string; daysLeft: number; hasCard: boolean }
  | { kind: "receipt"; tier: Tier; amountZar: number; paidAt: string; paidUntil: string; reference: string }
  | { kind: "payment_failed"; tier: Tier; accessEndsAt: string }
  | { kind: "cancelled"; accessUntil: string | null }
  | { kind: "plan_changed"; tier: Tier; isUpgrade: boolean; effectiveAt: string | null };

const day = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Johannesburg" }).format(new Date(iso));
const rand = (zar: number) => `R${zar.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Subject + plain text for a billing email. `appUrl` is the site root, for the billing link. */
export function billingEmailContent(email: BillingEmail, practiceName: string, appUrl: string) {
  const billing = `${appUrl.replace(/\/$/, "")}/pricing`;
  const hi = `Hi ${practiceName},`;

  switch (email.kind) {
    case "trial_ending": {
      const when = email.daysLeft <= 1 ? "tomorrow" : `in ${email.daysLeft} days`;
      return {
        subject: `Your KeptCare trial ends ${when}`,
        text: [
          hi,
          "",
          `Your free trial ends ${when}, on ${day(email.trialEndsAt)}.`,
          email.hasCard
            ? `Your card on file will be charged ${rand(PLAN_PRICES_ZAR.starter)} for the Starter plan that day, then monthly. To change plan or cancel, go to ${billing}.`
            : `To keep using KeptCare after that, choose a plan at ${billing}.`,
        ].join("\n"),
      };
    }
    case "receipt":
      return {
        subject: `KeptCare receipt: ${rand(email.amountZar)}`,
        text: [
          hi,
          "",
          "Thanks, we've received your payment.",
          "",
          `Plan: ${PLAN_NAMES[email.tier]}`,
          `Amount: ${rand(email.amountZar)}`,
          `Paid on: ${day(email.paidAt)}`,
          `Paid up to: ${day(email.paidUntil)}`,
          `Reference: ${email.reference}`,
          "",
          `Billing settings: ${billing}`,
        ].join("\n"),
      };
    case "payment_failed":
      return {
        subject: "We couldn't take your KeptCare payment",
        text: [
          hi,
          "",
          `Your ${PLAN_NAMES[email.tier]} subscription was due for renewal, but we haven't received the payment.`,
          `Your access continues until ${day(email.accessEndsAt)}. To keep it, check your card with PayFast or choose a plan again at ${billing}.`,
          "",
          "If you've already sorted this out, you can ignore this email.",
        ].join("\n"),
      };
    case "cancelled":
      return {
        subject: "Your KeptCare subscription is cancelled",
        text: [
          hi,
          "",
          "Your subscription has been cancelled and you won't be charged again.",
          email.accessUntil
            ? `You can keep using KeptCare until ${day(email.accessUntil)}.`
            : "Your access ends now.",
          `Changed your mind? Choose a plan at ${billing}.`,
        ].join("\n"),
      };
    case "plan_changed":
      return {
        subject: `Your KeptCare plan is changing to ${PLAN_NAMES[email.tier]}`,
        text: [
          hi,
          "",
          email.isUpgrade
            ? `You're now on the ${PLAN_NAMES[email.tier]} plan. The new features are available straight away.`
            : `Your plan will change to ${PLAN_NAMES[email.tier]}${email.effectiveAt ? ` on ${day(email.effectiveAt)}` : " at your next billing date"}. Until then you keep your current features.`,
          `From your next billing date you'll be charged ${rand(PLAN_PRICES_ZAR[email.tier])} a month.`,
          "",
          `Billing settings: ${billing}`,
        ].join("\n"),
      };
  }
}
