/**
 * A number the person TYPED into a box, as the server should receive it (lane A's ChatGPT check on #2892 and #2893; App Overwatch 2026-12-19: ONE parse for every number box). A plain decimal, including ".5" and "5."
 * and a leading minus, goes as a NUMBER, so the server answers a value that is out of range in its own range words and never tells someone that ".5" is "not a number". Anything else ("1,5", "5 g", "abc", "1e3")
 * goes as the typed TEXT, so the server's own words say so (so does a plain decimal too long to be a finite number). Nothing is rounded, and a blank is the caller's business (this never receives one to send).
 */
export function typedNumberOrText(text: string): number | string {
  const value = text.trim();
  // A run of 309+ digits matches the pattern but Number() overflows to Infinity, which JSON turns into null (a blank, or on a target form a CLEAR): such text goes as typed, so the server's own words refuse it (lane A, App Overwatch 2026-12-19).
  const number = Number(value);
  return /^-?(?:\d+\.?\d*|\.\d+)$/.test(value) && Number.isFinite(number) ? number : value;
}
