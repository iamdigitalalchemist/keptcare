import { describe, it, expect } from "vitest";
import { withinSendingHours } from "./sending-hours";

describe("withinSendingHours (08:00–19:00 SAST = 06:00–17:00 UTC)", () => {
  it("allows the working day", () => {
    expect(withinSendingHours(new Date("2026-12-02T06:00:00Z"))).toBe(true); // 08:00 SAST
    expect(withinSendingHours(new Date("2026-12-02T16:59:00Z"))).toBe(true); // 18:59 SAST
  });
  it("blocks early morning and evening", () => {
    expect(withinSendingHours(new Date("2026-12-02T05:59:00Z"))).toBe(false); // 07:59 SAST
    expect(withinSendingHours(new Date("2026-12-02T17:00:00Z"))).toBe(false); // 19:00 SAST
    expect(withinSendingHours(new Date("2026-12-02T23:00:00Z"))).toBe(false); // 01:00 SAST
  });
});
