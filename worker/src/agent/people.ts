import type { User } from "../auth";

export interface Person {
  id: number;
  name: string;
  /** What the others call them: ["Amma"]. Never used by the person themselves: their "amma" is someone else. */
  called: string[];
}

// The same relation in other spellings, so "mom" and "அம்மா" find the person called "Amma".
const SAME: Record<string, string> = {
  அம்மா: "amma", mom: "amma", mum: "amma", mummy: "amma", mother: "amma",
  அப்பா: "appa", dad: "appa", daddy: "appa", father: "appa",
  பாட்டி: "paati", patti: "paati", paatti: "paati", grandma: "paati",
  தாத்தா: "thatha", thaatha: "thatha", grandpa: "thatha",
  அக்கா: "akka", அண்ணா: "anna", தம்பி: "thambi", தங்கச்சி: "thangachi", thangachchi: "thangachi",
};
const KIN = new Set(Object.values(SAME));

export function sameName(v: string): string {
  const n = v.trim().toLowerCase();
  return Object.hasOwn(SAME, n) ? SAME[n] : n;
}

export async function loadFamily(db: D1Database): Promise<Person[]> {
  const rows = await db.prepare("SELECT id, name, called FROM users ORDER BY id").all<{ id: number; name: string; called: string | null }>();
  return rows.results.map((r) => ({ id: r.id, name: r.name, called: (r.called ?? "").split(",").map((c) => c.trim()).filter(Boolean) }));
}

export function findPerson(family: Person[], name: string, speaker: User): Person | null {
  const n = sameName(name);
  return (
    family.find((p) => sameName(p.name) === n) ??
    family.find((p) => p.id !== speaker.id && p.called.some((c) => sameName(c) === n)) ??
    null
  );
}

/** Every way the speaker may write this person's name: "Hema", "Amma", "mom", "அம்மா". */
export function namesFor(family: Person[], name: string, speaker: User): string[] {
  const p = findPerson(family, name, speaker);
  const names = [name.trim(), ...(p && p.id !== speaker.id ? [...p.called, p.name] : [])];
  const same = new Set(names.map(sameName));
  return [...new Set([...names, ...same, ...Object.keys(SAME).filter((k) => same.has(SAME[k]))])];
}

/** For the prompt: "Pavan, Hema (Pavan calls them Amma)". */
export function describeFamily(family: Person[], speaker: User): string {
  return family
    .map((p) => (p.called.length && p.id !== speaker.id ? `${p.name} (${speaker.name} calls them ${p.called.join(" or ")})` : p.name))
    .join(", ");
}

/** Someone the message seems to want reminded: "amma ku ... remind pannu", "அம்மாவுக்கு ...", "remind mom to ...". Or null. */
export function namedInMessage(message: string | undefined, family: Person[], speaker: User): string | null {
  const isPerson = (w: string) => {
    const n = sameName(w);
    return n !== sameName(speaker.name) && (KIN.has(n) || findPerson(family, w, speaker) !== null);
  };
  const english = /\bremind\s+(?:my\s+)?([a-z]+)\b/i.exec(message ?? "")?.[1];
  if (english && isPerson(english)) return english;
  for (const w of (message ?? "").match(/[\u0B80-\u0BFF]+/g) ?? []) {
    const stem = w.replace(/(?:வு)?க்கு$/, "");
    if (stem !== w && isPerson(stem)) return stem;
  }
  const words = (message ?? "").toLowerCase().match(/[a-z]+/g) ?? [];
  for (const [i, w] of words.entries()) {
    if (isPerson(w) && /^k?ku$/.test(words[i + 1] ?? "")) return w;
    // "ammaku", "ammavuku", and "dhruvukku", whose v is part of the name.
    for (const ending of [/u?k?ku$/, /vu?k?ku$/]) {
      const joined = w.replace(ending, "");
      if (joined !== w && isPerson(joined)) return joined;
    }
  }
  return null;
}
