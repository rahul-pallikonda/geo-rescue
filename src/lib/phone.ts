const ALLOWED_PHONE_CHARS_RE = /^[+\d\s().-]+$/;

/**
 * Normalizes a victim-entered phone number into a safe `tel:` URI,
 * or returns null when the input is empty or not a callable number.
 */
export function getCallablePhoneHref(phone?: string): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  if (!trimmed || !ALLOWED_PHONE_CHARS_RE.test(trimmed)) {
    return null;
  }

  const hasLeadingPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 3 || digits.length > 15) {
    return null;
  }

  return `tel:${hasLeadingPlus ? "+" : ""}${digits}`;
}
