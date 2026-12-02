import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const dateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "UTC",
});

export function formatDate(value: string | number | Date | null | undefined) {
  // Optional fields (DOB, last visit) can be empty; Intl throws on an invalid date.
  const date = value == null || value === "" ? null : new Date(value);
  return date && !Number.isNaN(date.getTime()) ? dateFormatter.format(date) : "—";
}

// PostgREST returns at most 1,000 rows per request, so read in pages until a short one.
// shortcut: assumes the server's max-rows is >= PAGE_SIZE (Supabase default 1,000); lowering it would truncate again.
const PAGE_SIZE = 1000;

export async function fetchAllRows<T, E>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: E | null }>,
): Promise<{ data: T[] | null; error: E | null }> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) return { data: null, error };
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return { data: rows, error: null };
  }
}

export function formatNumber(value: number) {
  return new Intl.NumberFormat("en-GB").format(value);
}
