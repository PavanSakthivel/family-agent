import { describe, expect, it } from "vitest";
import { ampmUnclear } from "../src/util/ampm";

describe("ampmUnclear", () => {
  it.each([
    ["make it 7 instead", 19],
    ["make it 7 instead", 7],
    ["change to 7:30", 19],
    ["I am free at 7", 19],
    ["make it seven", 7],
    ["make it 12", 0],
    ["sometime 6-7", 18],
    ["18/12 at 7", 7],
    ["7 ku maathu", 7],
    ["7 மணிக்கு மாற்று", 19],
    ["ஏழு மணிக்கு மாற்று", 7],
  ])("%s (%i:00) needs asking", (m, h) => expect(ampmUnclear(m, h)).toBe(true));

  it.each([
    ["make it 7 am", 7],
    ["7pm", 19],
    ["7 p.m. please", 19],
    ["make it 7 in the evening", 19],
    ["tomorrow morning 7", 7],
    ["kaalaila 7 maniku", 7],
    ["காலை 7 மணிக்கு மாற்று", 7],
    ["make it 19:00", 19],
    ["push it by 1 hour", 13],
    ["one hour later", 13],
    ["move it to the 7th", 7],
    ["yes", 7],
    ["move it to 2026-12-07", 7],
    ["18/07 ku maathu", 7],
    ["move it to 7/12", 7],
    ["move it to 7-12-2026", 7],
  ])("%s (%i:00) is clear", (m, h) => expect(ampmUnclear(m, h)).toBe(false));
});
