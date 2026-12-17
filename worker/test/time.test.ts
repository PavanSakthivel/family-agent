import { describe, expect, it } from "vitest";
import { formatIst, istDay } from "../src/util/time";

describe("IST helpers", () => {
  it("rolls the day over at IST midnight, not UTC midnight", () => {
    const utc1829 = Date.UTC(2026, 11, 14, 18, 29) / 1000; // 23:59 IST on the 14th
    const utc1830 = Date.UTC(2026, 11, 14, 18, 30) / 1000; // 00:00 IST on the 15th
    expect(istDay(utc1829)).toBe("2026-12-14");
    expect(istDay(utc1830)).toBe("2026-12-15");
  });

  it("formats in IST", () => {
    expect(formatIst(Date.UTC(2026, 11, 15, 5, 37) / 1000)).toBe("Tue 15 Dec 2026, 11:07 IST");
  });
});
