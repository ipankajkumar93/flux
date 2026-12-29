// Splits a text into its numbers and the words between them, for PrivateNumbers.svelte.

/** "Up 6d 4h" -> "Up ", "6d", " ", "4h". A unit written onto a number belongs to it: "6d" says as much as "6". */
export function splitNumbers(text: string): { text: string; number: boolean }[] {
  return text
    .split(/(\d+(?:[.,]\d+)*\p{L}*)/u)
    .map((part, i) => ({ text: part, number: i % 2 === 1 }))
    .filter((part) => part.text !== '');
}
