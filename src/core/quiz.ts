// Chords for random quizzes. Higher levels also include the rows below
export const QUIZ_ROOTS = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
export const QUIZ_KINDS = [
  ["", "m"],
  ["7", "M7", "m7", "m7(b5)", "dim7", "sus4", "aug", "6", "m6", "7sus4"],
  ["9", "M9", "m9", "add9", "mM7", "7(b9)", "7(#9)", "13", "M7(#11)", "dim"],
];

export function randomQuizChord(level: number): string {
  const kinds = QUIZ_KINDS.slice(0, level).flat();
  return QUIZ_ROOTS[Math.floor(Math.random() * QUIZ_ROOTS.length)] + kinds[Math.floor(Math.random() * kinds.length)];
}
