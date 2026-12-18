import { istDay } from "../util/time";

export interface Note {
  id: number;
  text: string;
  shared: number;
  updated_at: number;
  user_id: number;
  by_name: string;
}

const MAX_LOADED = 500;

/** Everything this person may see: their own facts, and the ones shared with the family. Newest first. */
export function notesQuery(db: D1Database, userId: number): D1PreparedStatement {
  return db
    .prepare(
      `SELECT n.id, n.text, n.shared, n.updated_at, n.user_id, u.name AS by_name
       FROM notes n JOIN users u ON u.id = n.user_id
       WHERE n.user_id = ?1 OR n.shared = 1
       ORDER BY n.updated_at DESC, n.id DESC LIMIT ${MAX_LOADED}`,
    )
    .bind(userId);
}

// Two letters can matter ("EB", "AC", "TV"), except in these words, which are in every other sentence.
const SMALL = new Set("am an as at be by do go he if in is it me my no of on or so to up us we ok da di ma pa ku la um en".split(" "));
const words = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter((w) => w.length > 1 && !SMALL.has(w)));

/** Best matches first, by shared words; the newest come next. The LLM judges meaning, so "saavi" can still find "key". */
export function rankNotes(notes: Note[], text: string): { note: Note; score: number }[] {
  const asked = words(text);
  return notes
    .map((note) => ({ note, score: [...words(note.text)].filter((w) => asked.has(w)).length }))
    .sort((a, b) => b.score - a.score); // stable: newest first within a score
}

/** "[note 3] car key is in the drawer (since 2026-12-18)" */
export function describeNote(n: Note, userId: number): string {
  const who = n.user_id !== userId ? `, from ${n.by_name}` : "";
  return `[note ${n.id}] ${n.text} (since ${istDay(n.updated_at)}${who}${n.shared ? ", shared with the family" : ""})`;
}
