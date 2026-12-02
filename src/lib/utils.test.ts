import { describe, it, expect } from "vitest";
import { fetchAllRows, formatDate } from "./utils";

describe("fetchAllRows", () => {
  const table = Array.from({ length: 2500 }, (_, i) => i);
  const fakePage = (from: number, to: number) =>
    Promise.resolve({ data: table.slice(from, to + 1), error: null });

  it("reads every page past the 1,000-row cap", async () => {
    const calls: number[] = [];
    const { data } = await fetchAllRows((from, to) => (calls.push(from), fakePage(from, to)));
    expect(data).toEqual(table);
    expect(calls).toEqual([0, 1000, 2000]);
  });

  it("stops after an exact multiple with one empty page", async () => {
    const { data } = await fetchAllRows((from, to) =>
      Promise.resolve({ data: table.slice(0, 1000).slice(from, to + 1), error: null }),
    );
    expect(data).toHaveLength(1000);
  });

  it("returns the error instead of partial data", async () => {
    const { data, error } = await fetchAllRows((from, to) =>
      from === 0 ? fakePage(from, to) : Promise.resolve({ data: null, error: "boom" }),
    );
    expect(data).toBeNull();
    expect(error).toBe("boom");
  });
});

describe("formatDate", () => {
  it("formats a valid date as dd/mm/yyyy (UTC)", () => {
    expect(formatDate("1990-07-21")).toBe("21/07/1990");
  });

  it("returns a dash for empty or invalid values instead of throwing", () => {
    expect(formatDate("")).toBe("—");
    expect(formatDate(null)).toBe("—");
    expect(formatDate(undefined)).toBe("—");
    expect(formatDate("not a date")).toBe("—");
  });
});
