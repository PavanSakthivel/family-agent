import { isTamil } from "./prefilter";
import { isTanglish } from "./tanglish";

/** What a phone should say out loud, and which voice to say it with. */
export interface Speech {
  text: string;
  lang: "ta-IN" | "en-IN";
}

/**
 * Text-to-speech voices read Tamil script well but guess badly at Tanglish ("ezhundhen", "elunthen"),
 * so a Tanglish reply is shown as typed and spoken from Tamil script.
 * `spoken` is the Tamil-script version, when there is one.
 */
export function speechFor(reply: string, spoken: string | null): Speech {
  if (isTamil(reply)) return { text: reply, lang: "ta-IN" };
  if (spoken && isTamil(spoken)) return { text: spoken, lang: "ta-IN" };
  // No Tamil script to read from: a Tamil voice is still the closer guess for Tanglish.
  return { text: reply, lang: isTanglish(reply) ? "ta-IN" : "en-IN" };
}
