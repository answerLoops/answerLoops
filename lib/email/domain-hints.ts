// Second-level labels that sit under a country code and are part of the
// registered domain itself (example.co.uk is the root, mail.example.co.uk is
// a subdomain). Not a full public-suffix list: it only has to be right for the
// common cases, because the result is advice shown to the user, never a gate.
const COUNTRY_SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac'])

/**
 * True when the value looks like a registered root domain (example.com,
 * example.co.uk) rather than a subdomain (help.example.com).
 *
 * Receiving customer email points the domain's MX records at answerLoops, so on
 * a root domain that also hosts company mailboxes it would redirect that mail.
 * The setup form uses this to recommend a support subdomain before the person
 * has added any DNS records.
 */
export function isLikelyRootDomain(input: string): boolean {
  const labels = input.trim().toLowerCase().replace(/\.$/, '').split('.').filter(Boolean)
  if (labels.length < 2) return false
  if (labels.length === 2) return true
  if (labels.length === 3) {
    const [, second, tld] = labels
    return tld.length === 2 && COUNTRY_SECOND_LEVEL.has(second)
  }
  return false
}
