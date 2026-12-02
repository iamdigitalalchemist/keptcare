import { describe, it, expect } from "vitest";
import { billingEmailContent } from "./billing-email-content";

const app = "https://www.kept-care.co.za/";

describe("billingEmailContent", () => {
  it("trial ending: says when, and what happens with or without a card", () => {
    const withCard = billingEmailContent({ kind: "trial_ending", trialEndsAt: "2026-12-05T08:00:00Z", daysLeft: 3, hasCard: true }, "Smile", app);
    expect(withCard.subject).toBe("Your KeptCare trial ends in 3 days");
    expect(withCard.text).toContain("5 December 2026");
    expect(withCard.text).toContain("charged R3");
    const noCard = billingEmailContent({ kind: "trial_ending", trialEndsAt: "2026-12-05T08:00:00Z", daysLeft: 1, hasCard: false }, "Smile", app);
    expect(noCard.subject).toBe("Your KeptCare trial ends tomorrow");
    expect(noCard.text).toContain("choose a plan at https://www.kept-care.co.za/pricing");
  });

  it("receipt: plan, amount, dates and reference", () => {
    const { subject, text } = billingEmailContent(
      { kind: "receipt", tier: "growth", amountZar: 5000, paidAt: "2026-12-02T10:00:00Z", paidUntil: "2027-01-02T10:00:00Z", reference: "PF123" },
      "Smile",
      app,
    );
    expect(subject).toMatch(/^KeptCare receipt: R5.000,00$/);
    expect(text).toContain("Plan: Growth");
    expect(text).toContain("Paid up to: 2 January 2027");
    expect(text).toContain("Reference: PF123");
  });

  it("payment failed, cancelled and plan change read correctly", () => {
    expect(billingEmailContent({ kind: "payment_failed", tier: "pro", accessEndsAt: "2026-12-05T00:00:00Z" }, "S", app).text).toContain(
      "continues until 5 December 2026",
    );
    expect(billingEmailContent({ kind: "cancelled", accessUntil: null }, "S", app).text).toContain("Your access ends now.");
    const down = billingEmailContent({ kind: "plan_changed", tier: "starter", isUpgrade: false, effectiveAt: "2026-12-20T00:00:00Z" }, "S", app);
    expect(down.text).toContain("will change to Starter on 20 December 2026");
    const up = billingEmailContent({ kind: "plan_changed", tier: "pro", isUpgrade: true, effectiveAt: null }, "S", app);
    expect(up.text).toContain("You're now on the Pro plan");
  });
});
