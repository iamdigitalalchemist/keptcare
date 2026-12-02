import { describe, it, expect } from "vitest";
import { inviteEmailContent } from "./invite-email";

describe("inviteEmailContent", () => {
  it("names the practice, inviter, role, link and expiry", () => {
    const { subject, text } = inviteEmailContent({
      practiceName: "Smile Dental",
      inviterEmail: "owner@smile.co.za",
      roleName: "Receptionist",
      expiresAt: "2026-12-09T10:00:00Z",
      link: "https://www.kept-care.co.za/accept-invite?token=abc",
    });
    expect(subject).toBe("Join Smile Dental on KeptCare");
    expect(text).toContain("owner@smile.co.za has invited you to join Smile Dental on KeptCare as Receptionist.");
    expect(text).toContain("https://www.kept-care.co.za/accept-invite?token=abc");
    expect(text).toContain("expires on 9 December 2026");
  });

  it("reads naturally without inviter or role", () => {
    const { text } = inviteEmailContent({ practiceName: "P", inviterEmail: null, roleName: null, expiresAt: "2026-12-09T10:00:00Z", link: "L" });
    expect(text.startsWith("You've been invited to join P on KeptCare.")).toBe(true);
  });
});
