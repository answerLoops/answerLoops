import { describe, expect, it } from 'vitest'
import { removeHistory } from '@/lib/email/history'
import { htmlToText } from '@/lib/email/inbound'
import { decodeHtmlEntities } from '@/lib/html/entities'

describe('decodeHtmlEntities', () => {
  it.each([
    ['It&rsquo;s broken &mdash; again&hellip;', 'It’s broken — again…'],
    ['&ldquo;Export&rdquo; &#8211; &#x2019;', '“Export” – ’'],
    ['Andr&eacute;, Zo&euml;, &Uuml;ber, ma&ntilde;ana, gar&ccedil;on', 'André, Zoë, Über, mañana, garçon'],
    ['5 &lt; 6 &amp;&amp; a &gt; b &apos;x&apos;', "5 < 6 && a > b 'x'"],
    ['&#128512;', '😀'],
  ])('%s', (input, expected) => {
    expect(decodeHtmlEntities(input)).toBe(expected)
  })

  it('reads 128-159 the way browsers do, as Windows-1252', () => {
    expect(decodeHtmlEntities('It&#146;s &#147;fine&#148; &#150; ok')).toBe('It’s “fine” – ok')
  })

  it('decodes once, so text about HTML stays readable', () => {
    expect(decodeHtmlEntities('type &amp;lt;b&amp;gt; and &amp;nbsp;')).toBe('type &lt;b&gt; and &nbsp;')
  })

  it.each(['&unknown;', '&#0;', '&#xD800;', '&#9999999;', 'AT&T; Co', 'a&b', '&constructor;', '&toString;'])(
    'leaves %s as it is',
    (input) => {
      expect(decodeHtmlEntities(input)).toBe(input)
    },
  )
})

describe('htmlToText', () => {
  it('drops the invisible padding newsletters put in the preview line', () => {
    const pad = '&#847;&zwnj;&nbsp;&#8199;&shy;'.repeat(40)
    expect(htmlToText(`<div>Your invoice${pad}</div><div>Total: 12&nbsp;EUR</div>`)).toBe('Your invoice\nTotal: 12 EUR')
  })

  it('keeps the joiners inside Persian words and emoji', () => {
    const family = '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}'
    expect(htmlToText(`<p>می&zwnj;خواهم ${family}</p>`)).toBe(`می\u200cخواهم ${family}`)
  })
})

const thread = ['<earlier@example.com>']
const fromText = (text: string, subject = 'Re: Export', threadIds = thread) => removeHistory({ text, subject, threadIds })
const fromHtml = (html: string, subject = 'Re: Export', threadIds = thread) =>
  removeHistory({ text: htmlToText(html), html, subject, threadIds })

describe('quoted history in an HTML-only reply', () => {
  it('Gmail', () => {
    const html =
      '<div dir="ltr">Still broken for me.</div><br><div class="gmail_quote gmail_quote_container">' +
      '<div dir="ltr" class="gmail_attr">On Mon, Dec 28, 2026 at 9:14 AM Support &lt;help@example.com&gt; wrote:<br></div>' +
      '<blockquote class="gmail_quote" style="margin:0"><div>Try again</div><blockquote>older</blockquote></blockquote></div>'
    expect(fromHtml(html)).toBe('Still broken for me.')
  })

  it('Apple Mail', () => {
    const html =
      'Same error.<br><div><br><blockquote type="cite"><div>On Dec 28, 2026, at 9:14 AM, Support &lt;help@example.com&gt; wrote:</div>' +
      '<div>Try again</div></blockquote></div>'
    expect(fromHtml(html)).toBe('Same error.')
  })

  it.each([
    ['Yahoo', '<div id="ydp1yahoo_quoted_1" class="ydp1yahoo_quoted yahoo_quoted"><div>On Monday, December 28, 2026, Support wrote:</div><div><div>Try again</div></div></div>'],
    ['Proton', '<div class="protonmail_quote">On Monday, December 28th, 2026, Support wrote:<br><blockquote class="protonmail_quote" type="cite">Try again</blockquote><br></div>'],
  ])('%s', (_, quote) => {
    expect(fromHtml(`<div>Same error.</div><br>${quote}`)).toBe('Same error.')
  })

  it('Outlook', () => {
    const html =
      '<div>Same error here.</div><hr><div id="divRplyFwdMsg"><b>From:</b> Support &lt;help@example.com&gt;<br><b>Sent:</b> Monday, December 28, 2026 9:14 AM<br>' +
      '<b>To:</b> Sam<br><b>Subject:</b> Re: Export</div><div>Try again</div>'
    expect(fromHtml(html)).toBe('Same error here.')
  })

  it('Outlook, when the HTML wraps inside the header', () => {
    const html =
      '<p class="MsoNormal">Same error here.</p>\n<div style="border-top:solid #E1E1E1 1.0pt">\n<p class="MsoNormal"><b>From:</b> Support\n&lt;help@example.com&gt;\n<br>\n' +
      '<b>Sent:</b> Monday, December 28,\n2026 9:14 AM<br>\n<b>To:</b> Sam Lee &lt;sam@example.com&gt;;\nAna &lt;ana@example.com&gt;<br>\n<b>Subject:</b> RE: Export stops\nat 40%</p>\n</div>\n<p>Try again</p>'
    expect(fromHtml(html, 'RE: Export stops at 40%')).toBe('Same error here.')
  })

  it('keeps answers written between the quotes', () => {
    const html =
      '<div class="gmail_quote"><div class="gmail_attr">On Monday Support wrote:<br></div><blockquote class="gmail_quote">Which plan?</blockquote>' +
      '<div>Pro</div><blockquote class="gmail_quote">Which browser?</blockquote><div>Firefox</div></div>'
    const text = fromHtml(html)
    expect(text).toContain('Pro')
    expect(text).toContain('Firefox')
    expect(text).not.toContain('Which browser?')
  })

  it('keeps a blockquote the sender wrote', () => {
    expect(fromHtml('<p>Your docs say:</p><blockquote>Exports take a minute.</blockquote><p>Mine took ten.</p>')).toBe(
      'Your docs say:\nExports take a minute.\nMine took ten.',
    )
  })

  it('keeps the quote when it is all there is', () => {
    expect(fromHtml('<blockquote type="cite">It fails on save.</blockquote>')).toBe('It fails on save.')
  })
})

describe('a reply with nothing in it but the quote', () => {
  const quoteLines = (line: string) => [
    ['Gmail HTML', `<div dir="ltr"><br></div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">${line}<br></div><blockquote class="gmail_quote"><div>Try again</div><div>Then restart it.</div></blockquote></div>`],
    ['Thunderbird HTML', `<div class="moz-cite-prefix">${line}<br></div><blockquote type="cite" cite="mid:1@example.com"><p>Try again</p><p>Then restart it.</p></blockquote>`],
    ['plain text', `\n\n${line.replace('&lt;', '<').replace('&gt;', '>')}\n\n> Try again\n> Then restart it.\n`],
  ]

  it.each([
    ...quoteLines('On Mon, Dec 28, 2026 at 9:14 AM Support &lt;help@example.com&gt; wrote:'),
    ...quoteLines('On Monday, December 28, 2026, Support wrote:'),
    ...quoteLines('Le lun. 28 déc. 2026 à 09:14, Support &lt;help@example.com&gt; a écrit\u00a0:'),
    ...quoteLines('Le lun. 28 déc. 2026, à 09\u00a0h\u00a014, Support &lt;help@example.com&gt; a écrit\u00a0:'),
    ...quoteLines('2026年12月28日(月) 9:14 Support &lt;help@example.com&gt;:'),
  ])('keeps the whole quote: %s, %#', (_, body) => {
    const text = body.includes('<div') ? fromHtml(body) : fromText(body)
    expect(text).toContain('Support')
    expect(text).toContain('Try again')
    expect(text).toContain('Then restart it.')
  })

  it.each(['On Mon, Dec 28, 2026 at 9:14 AM Support <help@example.com> wrote:', 'Le lun. 28 déc. 2026 à 09:14, Support <help@example.com> a écrit :'])(
    'drops the quote below a message that looks like its first line: %s',
    (intro) => {
      const html = `<div dir="ltr">It failed at 10:45, see below:</div><br><div class="gmail_quote"><div class="gmail_attr">${intro.replace('<', '&lt;').replace('>', '&gt;')}<br></div><blockquote class="gmail_quote">Try again</blockquote></div>`
      for (const text of [fromText(`It failed at 10:45, see below:\n\n${intro}\n\n> Try again`), fromHtml(html)]) {
        expect(text).toContain('It failed at 10:45, see below:')
        expect(text).not.toContain('Try again')
      }
    },
  )

  it('drops an Apple Mail quote below a message with an amount and a colon', () => {
    const html =
      'You charged me $49.00 for this:<br><div><br><blockquote type="cite"><div>On Dec 28, 2026, at 9:14 AM, Support &lt;help@example.com&gt; wrote:</div>' +
      '<div>Try again</div></blockquote></div>'
    expect(fromHtml(html)).toBe('You charged me $49.00 for this:')
  })

  it('still drops the quote when the customer wrote one word', () => {
    expect(fromText('Thanks\n\nOn Mon, Dec 28, 2026 at 9:14 AM Support <help@example.com> wrote:\n\n> Try again')).toBe('Thanks')
    expect(fromHtml('<div dir="ltr">Thanks</div><br><div class="gmail_quote"><div class="gmail_attr">On Mon, Dec 28, 2026 at 9:14 AM Support wrote:<br></div><blockquote class="gmail_quote">Try again</blockquote></div>')).toBe('Thanks')
  })
})

describe('Outlook history in a plain-text reply', () => {
  const rule = '_'.repeat(32)
  const header = ['From: Support <help@example.com>', 'Sent: Monday, December 28, 2026 9:14 AM', 'To: Sam Lee', 'Subject: Re: Export']

  it('drops the header block and what follows', () => {
    expect(fromText(['Same error here.', '', rule, ...header, '', 'Try again'].join('\n'))).toBe('Same error here.')
    expect(fromText(['Same error here.', '', ...header, '', 'Try again'].join('\r\n'))).toBe('Same error here.')
  })

  it('drops everything from "-----Original Message-----"', () => {
    expect(fromText(['Same error here.', '', '-----Original Message-----', ...header, 'Try again'].join('\n'))).toBe('Same error here.')
  })

  it.each([
    ['AW: Export', 'Von: Support', 'Gesendet: Montag, 28. Dezember 2026 09:14', 'An: Sam', 'Betreff: Re: Export'],
    ['RE: Export', 'De : Support', 'Envoyé : lundi 28 décembre 2026 09:14', 'À : Sam', 'Objet : TR: Export'],
    ['Odp: Export', 'Od: Support', 'Wysłano: poniedziałek, 28 grudnia 2026 09:14', 'Do: Sam', 'Temat: Export'],
    ['RE: Export', 'От: Support', 'Отправлено: 28 декабря 2026 г. 9:14', 'Кому: Sam', 'Тема: Export'],
    ['回复: Export', '发件人: Support', '发送时间: 2026年12月28日 9:14', '收件人: Sam', '主题: Re: Export'],
  ])('finds the header in other languages, without a line above it: %s', (subject, ...block) => {
    expect(fromText(['Hallo', '', ...block, '', 'old'].join('\n'), subject)).toBe('Hallo')
  })

  it('keeps the headers of another email, and still finds the history below them', () => {
    const own = ['It bounced again:', '', 'From: billing@example.com', 'Sent: Sunday, December 27, 2026 8:02 PM', 'To: ana@example.com', 'Subject: Your invoice', '', 'Can you check?']
    expect(fromText([...own, '', rule, ...header, '', 'Try again'].join('\n'))).toBe(own.join('\n'))
  })

  // The last one has a sender line in a language the code doesn't know, and no address on it.
  it.each([
    ['From: Support <help@example.com>', 'Sent: Monday, December 28, 2026 9:14 AM', 'To: Sam', 'Subject: Re: Export'],
    ['De : Support', 'Envoyé : lundi 28 décembre 2026 09:14', 'À : Sam', 'Objet : RE: Export'],
    ['Từ: Support', 'Đã gửi: Thứ Hai, 28 Tháng Mười Hai 2026 9:14', 'Tới: Sam', 'Chủ đề: Re: Export'],
  ])('keeps an address the customer typed right above the header: %s', (...block) => {
    const text = fromText(['Please update my account.', 'New email: sam@new.com', '', ...block, '', 'Try again'].join('\n'))
    expect(text).toContain('Please update my account.\nNew email: sam@new.com')
  })

  it('drops the history below a message that ends with a colon', () => {
    expect(fromText(['Here is what I got at 09:14:', '', ...header, '', 'Try again'].join('\n'))).toBe('Here is what I got at 09:14:')
  })

  it('stops at the header when no blank line separates it', () => {
    expect(fromText(['New email: sam@new.com', ...header, '', 'Try again'].join('\n'))).toBe('New email: sam@new.com')
  })

  it('keeps an address typed right above a header in a language it does not know', () => {
    const block = ['מאת: Support <help@example.com>', 'נשלח: 28/12/2026 09:14', 'אל: Sam', 'נושא: Export']
    expect(fromText(['New email: sam@new.com', ...block, '', 'Try again'].join('\n'))).toBe('New email: sam@new.com')
  })

  it.each(['\u00a0', '\u202f'])('finds a French header with a non-breaking space before the colon (%j)', (space) => {
    const block = ['De', 'Envoyé', 'À', 'Objet'].map((label, i) => `${label}${space}: ${['Support <help@example.com>', 'lundi 28 décembre 2026 09:14', 'Sam', 'Export'][i]}`)
    expect(fromText(['Même erreur.', '', ...block, '', 'Réessayez'].join('\n'), 'RE: Export')).toBe('Même erreur.')
    expect(fromText(['Même erreur.', '', ...block, '', 'Réessayez'].join('\n'), `RE${space}: Export`)).toBe('Même erreur.')
  })

  it('keeps a bug report with a line across it', () => {
    const body = `Export settings:\n${rule}\nFrom: January\nTo: March\nStarted: 09:14\nResult: stops at 40%\nIt worked last week.`
    expect(fromText(body)).toBe(body)
  })
})

describe('an email that is not a reply', () => {
  const block = ['From: Ana <ana@example.com>', 'Sent: Monday, December 28, 2026 9:14 AM', 'To: Sam <sam@example.com>', 'Subject: Export', '', 'It fails on save.']

  it('keeps pasted headers, even with its own subject', () => {
    const body = ['Our customer got this:', '', ...block].join('\n')
    expect(fromText(body, 'Export', [])).toBe(body)
  })

  // The layouts and subjects Gmail, Outlook and Apple Mail really send. Forwards carry thread headers too.
  it.each([
    ['Gmail', 'Fwd: Export', ['---------- Forwarded message ---------', 'From: Ana <ana@example.com>', 'Date: Mon, Dec 28, 2026 at 9:14 AM', 'Subject: Export', 'To: Sam <sam@example.com>', '', '', 'It fails on save.']],
    ['Gmail, subject rewritten', 'Export is broken', ['---------- Forwarded message ---------', 'From: Ana <ana@example.com>', 'Date: Mon, Dec 28, 2026 at 9:14 AM', 'Subject: Export', 'To: Sam <sam@example.com>', '', '', 'It fails on save.']],
    ['Outlook', 'FW: Export', ['_'.repeat(32), ...block]],
    ['Outlook in German', 'WG: Export', ['Von: Ana <ana@example.com>', 'Gesendet: Montag, 28. Dezember 2026 09:14', 'An: Sam', 'Betreff: Export', '', 'It fails on save.']],
    ['Outlook in Turkish', 'İLT: Export', ['Kimden: Ana <ana@example.com>', 'Tarih: 28 Aralık 2026 Pazartesi 09:14', 'Kime: Sam', 'Konu: Export', '', 'It fails on save.']],
    ['Apple Mail', 'Fwd: Export', ['Begin forwarded message:', '', '> From: Ana <ana@example.com>', '> Subject: Export', '> Date: December 28, 2026 at 9:14:00 AM', '> ', '> It fails on save.']],
  ])('keeps a forward whole: %s', (_, subject, forwarded) => {
    const body = ['Can you look at this?', '', ...forwarded].join('\n')
    expect(fromText(body, subject)).toBe(body)
  })

  it.each([
    ['Gmail', '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">---------- Forwarded message ---------<br>From: <strong>Ana</strong> &lt;ana@example.com&gt;<br>Date: Mon, Dec 28, 2026 at 9:14 AM<br>Subject: Export<br>To: Sam<br></div><br><br><blockquote class="gmail_quote">It fails on save.</blockquote></div>'],
    ['Outlook', '<hr><div id="divRplyFwdMsg"><b>From:</b> Ana<br><b>Sent:</b> Monday, December 28, 2026 9:14 AM<br><b>To:</b> Sam<br><b>Subject:</b> Export</div><div>It fails on save.</div>'],
    ['Apple Mail', '<div>Begin forwarded message:</div><blockquote type="cite"><div><b>From: </b>Ana</div><div><b>Subject: </b>Export</div><div><b>Date: </b>December 28, 2026 at 9:14 AM</div><div>It fails on save.</div></blockquote>'],
  ])('keeps an HTML-only forward: %s', (_, forwarded) => {
    const text = fromHtml(`<div>Can you look at this?</div>${forwarded}`, 'Fwd: Export')
    expect(text).toContain('Can you look at this?')
    expect(text).toContain('Ana')
    expect(text).toContain('It fails on save.')
  })
})

it('stays fast on hostile input', () => {
  const big = 200_000
  const started = Date.now()
  for (const html of ['\u200c'.repeat(big) + 'x', '<div class="gmail_quote">'.repeat(big / 20), '&'.repeat(big), '<blockquote type="cite">'.repeat(big / 20)]) {
    fromHtml(html)
  }
  for (const text of ['Subject: Export\n', 'From: a@b 9:14\nSubject: Expo\n', 'a:\n', '-', `${'_'.repeat(30)}\n`, ' ']) {
    fromText(text.repeat(big / text.length) + 'x')
  }
  expect(Date.now() - started).toBeLessThan(2000)
})
