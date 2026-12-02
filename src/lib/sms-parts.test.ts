import { describe, it, expect } from "vitest";
import { smsParts } from "./sms-parts";

describe("smsParts", () => {
  it("counts GSM-7 messages at 160, then 153 per part", () => {
    expect(smsParts("a".repeat(160))).toBe(1);
    expect(smsParts("a".repeat(161))).toBe(2);
    expect(smsParts("a".repeat(306))).toBe(2);
    expect(smsParts("a".repeat(307))).toBe(3);
  });
  it("counts extension characters twice", () => {
    expect(smsParts("€".repeat(80))).toBe(1);
    expect(smsParts("€".repeat(81))).toBe(2);
  });
  it("switches to 70/67 for Unicode", () => {
    expect(smsParts("😀" + "a".repeat(68))).toBe(1);
    expect(smsParts("😀" + "a".repeat(69))).toBe(2);
  });
});
