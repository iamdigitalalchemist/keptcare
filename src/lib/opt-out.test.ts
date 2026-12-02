import { describe, it, expect } from "vitest";
import { emailUnsubscribeFooter, isStopReply, unsubscribeToken, verifyUnsubscribeToken, withSmsOptOut } from "./opt-out";

describe("emailUnsubscribeFooter", () => {
  it("links to /unsubscribe with a token and escapes the practice name", () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test-key";
    const f = emailUnsubscribeFooter("3f2b8c1e-5d4a-4e7b-9a1c-0123456789ab", "Smith & <Sons>", "https://app.test/");
    expect(f.html).toContain('href="https://app.test/unsubscribe?token=3f2b8c1e-');
    expect(f.html).toContain("Smith &#38; &#60;Sons&#62;");
    expect(f.text).toContain("Unsubscribe: https://app.test/unsubscribe?token=");
  });
});

const id = "3f2b8c1e-5d4a-4e7b-9a1c-0123456789ab";

describe("isStopReply", () => {
  it("matches opt-out keywords in any case, with trailing punctuation", () => {
    for (const t of ["STOP", " stop ", "Stop!", "unsubscribe", "OPT OUT", "end."]) expect(isStopReply(t)).toBe(true);
  });
  it("ignores ordinary replies that merely contain the word", () => {
    for (const t of ["stop by tomorrow?", "please don't stop", "", null]) expect(isStopReply(t)).toBe(false);
  });
});

describe("withSmsOptOut", () => {
  it("appends the opt-out line once", () => {
    const once = withSmsOptOut("Time for your check-up. ");
    expect(once).toBe("Time for your check-up.\nReply STOP to opt out");
    expect(withSmsOptOut(once)).toBe(once);
  });
});

describe("unsubscribe tokens", () => {
  it("round-trips a genuine token", () => {
    expect(verifyUnsubscribeToken(unsubscribeToken(id, "k1"), "k1")).toBe(id);
  });
  it("rejects tampering, another key, a swapped id, or junk", () => {
    const t = unsubscribeToken(id, "k1");
    expect(verifyUnsubscribeToken(t, "k2")).toBeNull();
    expect(verifyUnsubscribeToken(t.slice(0, -2) + "xx", "k1")).toBeNull();
    expect(verifyUnsubscribeToken(t.replace(id, id.replace("3f", "4f")), "k1")).toBeNull();
    expect(verifyUnsubscribeToken("nonsense", "k1")).toBeNull();
    expect(verifyUnsubscribeToken(null, "k1")).toBeNull();
  });
});
