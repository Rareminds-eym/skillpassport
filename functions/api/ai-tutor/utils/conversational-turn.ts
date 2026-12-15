/** Only standalone social turns qualify; substantive follow-ups still retrieve evidence. */
export function isSocialTurn(message: string): boolean {
  return /^(?:(?:hi|hello|hey)(?: there)?|good (?:morning|afternoon|evening)|thanks(?: you)?|thank you(?: very much)?|bye|goodbye|how are you)[!.,?\s]*$/i.test(message.trim());
}
