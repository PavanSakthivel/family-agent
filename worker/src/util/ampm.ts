// Words that settle AM or PM, in English, Tamil and Tanglish. "I am" is not one of them.
const DAY_PART = new RegExp(
  [
    "(?<![a-z])(?<!\\bi\\s)(?:a\\.?m|p\\.?m)(?![a-z])",
    "\\b(?:morning|noon|afternoon|evening|night|tonight|midnight)",
    "\\b(?:kaa?lai\\w*|kaa?thaa?la\\w*|madh?iya\\w*|maa?lai\\w*|saa?ya\\w*|raa?th?t?h?iri\\w*|nightu)\\b",
    "காலை|மதிய|மாலை|சாயங்கால|சாயந்தர|இரவு|ராத்திரி|நைட்",
  ].join("|"),
  "i",
);

const HOUR_WORDS = [
  ["twelve", "பன்னிரண்டு"],
  ["one", "ஒரு மணி"],
  ["two", "இரண்டு", "ரெண்டு"],
  ["three", "மூன்று", "மூணு"],
  ["four", "நான்கு", "நாலு"],
  ["five", "ஐந்து", "அஞ்சு"],
  ["six", "ஆறு"],
  ["seven", "ஏழு"],
  ["eight", "எட்டு"],
  ["nine", "ஒன்பது"],
  ["ten", "பத்து"],
  ["eleven", "பதினொன்று", "பதினோரு"],
];

/**
 * True when the message names this hour ("make it 7 instead") without saying AM or PM.
 * `hour` is the 24-hour value the model picked. "by 2 hours", "19:00" and "7 pm" are not ambiguous.
 */
export function ampmUnclear(message: string, hour: number): boolean {
  if (DAY_PART.test(message)) return false;
  const h12 = hour % 12;
  // A number that is not part of a longer number, a date ("7th", "18/07", "2026-12-07") or a length of time ("1 hour").
  const numbers = message.matchAll(/(?<![\d:./-])(\d{1,2})(?:[:.]\d{2})?(?![\d:]|\/\d|-\d{1,2}[-/])(?!\s*(?:st|nd|rd|th|hours?|hrs?|mins?|minutes?|days?|weeks?|months?|மணி\s*நேர|நிமிட|நாள்))/gi);
  for (const m of numbers) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 12 && n % 12 === h12) return true;
  }
  const lower = message.toLowerCase();
  return HOUR_WORDS[h12].some((w) =>
    /^[a-z]+$/.test(w) ? new RegExp(`\\b${w}\\b(?!\\s+(?:hour|minute|day|week|month))`).test(lower) : lower.includes(w),
  );
}
