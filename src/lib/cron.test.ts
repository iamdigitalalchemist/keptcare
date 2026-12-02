import { describe, it, expect } from "vitest";
import { validCronRequest } from "./cron";

const req = (auth?: string) => new Request("https://x/api/cron/daily", { headers: auth ? { authorization: auth } : {} });

describe("validCronRequest", () => {
  it("accepts the matching bearer secret", () => {
    expect(validCronRequest(req("Bearer s3cret"), "s3cret")).toBe(true);
  });

  it("rejects a wrong or missing header", () => {
    expect(validCronRequest(req("Bearer nope"), "s3cret")).toBe(false);
    expect(validCronRequest(req(), "s3cret")).toBe(false);
  });

  it("fails closed when no secret is configured", () => {
    expect(validCronRequest(req("Bearer "), undefined)).toBe(false);
    expect(validCronRequest(req("Bearer "), "")).toBe(false);
  });
});
