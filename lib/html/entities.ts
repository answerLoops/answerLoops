/**
 * Decodes HTML character codes in text whose tags are already gone. One pass,
 * so text that was escaped on purpose (`&amp;lt;`) comes out as the sender
 * saw it (`&lt;`). A code that isn't known is left as it is.
 */

// The codes that turn up in email. Anything else arrives as a number.
const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
  laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›',
  ndash: '–', mdash: '—', hellip: '…', bull: '•', middot: '·',
  ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
  shy: '\u00ad', zwnj: '\u200c', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f',
  copy: '©', reg: '®', trade: '™', deg: '°', sect: '§', para: '¶', dagger: '†',
  euro: '€', pound: '£', yen: '¥', cent: '¢', curren: '¤',
  times: '×', divide: '÷', plusmn: '±', minus: '−', ne: '≠', le: '≤', ge: '≥', asymp: '≈',
  frac12: '½', frac14: '¼', frac34: '¾', sup1: '¹', sup2: '²', sup3: '³', micro: 'µ',
  larr: '←', uarr: '↑', rarr: '→', darr: '↓', harr: '↔',
  iexcl: '¡', iquest: '¿', ordf: 'ª', ordm: 'º', acute: '´', cedil: '¸', uml: '¨', macr: '¯',
  szlig: 'ß', aelig: 'æ', AElig: 'Æ', oelig: 'œ', OElig: 'Œ', oslash: 'ø', Oslash: 'Ø',
  eth: 'ð', ETH: 'Ð', thorn: 'þ', THORN: 'Þ',
}

// `&eacute;`, `&Uuml;`, `&ntilde;`: a letter and the mark that goes on it.
const MARKS: Record<string, string> = {
  grave: '\u0300', acute: '\u0301', circ: '\u0302', tilde: '\u0303',
  uml: '\u0308', ring: '\u030a', cedil: '\u0327', caron: '\u030c',
}

// Browsers read 128–159 as Windows-1252. Old Outlook mail still sends `&#146;`.
const WINDOWS_1252 =
  '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ'

function fromNumber(code: number): string | null {
  if (code >= 128 && code <= 159) return WINDOWS_1252[code - 128]
  const isSurrogate = code >= 0xd800 && code <= 0xdfff
  if (code === 0 || code > 0x10ffff || isSurrogate) return null
  return String.fromCodePoint(code)
}

function fromName(name: string): string | null {
  if (Object.hasOwn(NAMED, name)) return NAMED[name]
  const mark = MARKS[name.slice(1)]
  if (!mark || !/^[a-z]/i.test(name)) return null
  const letter = (name[0] + mark).normalize('NFC')
  return letter.length === 1 ? letter : null
}

export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]{1,30}));/gi, (whole, dec, hex, name) => {
    if (dec) return fromNumber(parseInt(dec, 10)) ?? whole
    if (hex) return fromNumber(parseInt(hex, 16)) ?? whole
    return fromName(name) ?? whole
  })
}
