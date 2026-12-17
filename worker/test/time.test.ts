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

import { istMonthRange, istToUnix, unixToIst } from "../src/util/time";

describe("IST parsing", () => {
  it("reads IST wall-clock times as UTC", () => {
    expect(istToUnix("2026-12-18 10:00")).toBe(Date.UTC(2026, 11, 18, 4, 30) / 1000);
    expect(istToUnix("2026-12-18T00:15")).toBe(Date.UTC(2026, 11, 17, 18, 45) / 1000);
    expect(unixToIst(Date.UTC(2026, 11, 18, 4, 30) / 1000)).toBe("2026-12-18 10:00");
  });

  it("rejects malformed and impossible dates", () => {
    for (const bad of ["", "tomorrow 10am", "2026-02-30 10:00", "2026-12-18 24:00", "2026-13-01 09:00", "18-12-2026 10:00"]) {
      expect(istToUnix(bad)).toBeNull();
    }
  });

  it("gives IST month bounds", () => {
    expect(istMonthRange("2026-12")).toEqual([Date.UTC(2026, 10, 30, 18, 30) / 1000, Date.UTC(2026, 11, 31, 18, 30) / 1000]);
    expect(istMonthRange("2026-13")).toBeNull();
  });
});
