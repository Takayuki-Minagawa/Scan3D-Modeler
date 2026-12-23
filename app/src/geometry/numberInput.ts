/** 空欄は0とみなさず、不正な入力として扱う。 */
export function parseNumber(text: string): number {
  return text.trim() ? Number(text) : NaN;
}
