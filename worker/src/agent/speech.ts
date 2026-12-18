import { isTamil } from "./prefilter";
import { isTanglish } from "./tanglish";

/** What a phone should say out loud, and which voice to say it with. */
export interface Speech {
  text: string;
  lang: "ta-IN" | "en-IN";
}

/** True when a Tanglish reply has no Tamil-script version yet, so a voice would mispronounce it. */
export function needsTamilScript(reply: string, spoken: string | null): boolean {
  return !isTamil(reply) && isTanglish(reply) && !(spoken && isTamil(spoken));
}

/** Asks for the Tamil-script version alone, for when the model left it out. */
export const toTamilScript = (reply: string) => [
  {
    role: "system" as const,
    content:
      "Rewrite the Tanglish text in Tamil script for a Tamil text-to-speech voice. Same words and meaning, everyday spoken Tamil with correct spelling. " +
      "Write English words the way they sound in Tamil script, and numbers and times as spoken words. Answer with only the rewritten text.",
  },
  { role: "user" as const, content: reply },
];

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
