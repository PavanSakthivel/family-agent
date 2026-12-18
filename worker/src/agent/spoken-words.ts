import { isTamil } from "./prefilter";

/** How to say common list items and expense categories with a Tamil voice. English words are written by sound. */
const SPOKEN: Record<string, string> = {
  // Tanglish
  paal: "பால்",
  thayir: "தயிர்",
  muttai: "முட்டை",
  arisi: "அரிசி",
  paruppu: "பருப்பு",
  uppu: "உப்பு",
  puli: "புளி",
  sakkarai: "சர்க்கரை",
  vellam: "வெல்லம்",
  ennai: "எண்ணெய்",
  nei: "நெய்",
  vengayam: "வெங்காயம்",
  vengaayam: "வெங்காயம்",
  thakkali: "தக்காளி",
  thakkaali: "தக்காளி",
  urulaikizhangu: "உருளைக்கிழங்கு",
  poondu: "பூண்டு",
  inji: "இஞ்சி",
  milagai: "மிளகாய்",
  milagu: "மிளகு",
  manjal: "மஞ்சள்",
  thengai: "தேங்காய்",
  thengaai: "தேங்காய்",
  kothamalli: "கொத்தமல்லி",
  karuveppilai: "கறிவேப்பிலை",
  keerai: "கீரை",
  kaikari: "காய்கறி",
  vazhaipazham: "வாழைப்பழம்",
  pazham: "பழம்",
  maavu: "மாவு",
  // English
  milk: "மில்க்",
  curd: "கர்ட்",
  egg: "எக்",
  eggs: "எக்ஸ்",
  bread: "பிரெட்",
  butter: "பட்டர்",
  rice: "ரைஸ்",
  dal: "தால்",
  sugar: "சுகர்",
  salt: "சால்ட்",
  oil: "ஆயில்",
  tea: "டீ",
  coffee: "காபி",
  onion: "ஆனியன்",
  onions: "ஆனியன்ஸ்",
  tomato: "டொமேட்டோ",
  carrot: "கேரட்",
  potato: "பொட்டேட்டோ",
  chicken: "சிக்கன்",
  fish: "ஃபிஷ்",
  soap: "சோப்",
  shampoo: "ஷாம்பூ",
  biscuit: "பிஸ்கட்",
  // Amounts
  packet: "பாக்கெட்",
  packets: "பாக்கெட்",
  kilo: "கிலோ",
  kg: "கிலோ",
  litre: "லிட்டர்",
  liter: "லிட்டர்",
  dozen: "டஜன்",
  // Expense categories
  vegetables: "காய்கறி",
  groceries: "மளிகை",
  petrol: "பெட்ரோல்",
  medicine: "மருந்து",
  electricity: "கரண்ட்",
  food: "சாப்பாடு",
  transport: "போக்குவரத்து",
  rent: "வாடகை",
  fruits: "பழங்கள்",
};

/** The Tamil-script way to say an item, or null when a word isn't known (the LLM should say it then). */
export function spokenWord(item: string): string | null {
  if (isTamil(item)) return item;
  const words = item.toLowerCase().split(/\s+/).map((w) => (/^\d+$/.test(w) ? w : Object.hasOwn(SPOKEN, w) ? SPOKEN[w] : null));
  return words.includes(null) ? null : words.join(" ");
}

/** A copy of a tool result with every name in it made speakable; unknown words stay as they were saved. */
export function speakable<T>(value: T): T {
  if (typeof value === "string") return (spokenWord(value) ?? value) as T;
  if (Array.isArray(value)) return value.map(speakable) as T;
  return value;
}
