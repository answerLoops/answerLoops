import { sendSystemEmail } from '@/lib/email/system'
import { appOrigin } from '@/lib/site'
import { mintNewsletterConfirmToken } from './confirm-token'

const SUPPORT_EMAIL = 'support@answerloops.com'

/**
 * Asks an address to confirm a newsletter signup. The link goes to the
 * confirmation page, which only subscribes the address after the recipient
 * presses its button; until then nothing about the address is stored. A
 * personal note, so it uses the plain layout without the wordmark.
 */
export async function sendNewsletterConfirmRequest(email: string): Promise<void> {
  const fromAddress =
    process.env.RESEND_NEWSLETTER_FROM ??
    process.env.RESEND_FROM ??
    'Nathan from answerLoops <nathan@answerloops.com>'
  const base = appOrigin() ?? 'https://answerloops.com'
  const confirmUrl = `${base}/unsubscribe/confirm?token=${encodeURIComponent(mintNewsletterConfirmToken(email))}`

  await sendSystemEmail({
    label: 'newsletter confirm request',
    variant: 'personal',
    from: fromAddress,
    to: email,
    replyTo: SUPPORT_EMAIL,
    subject: 'Confirm your answerLoops newsletter signup',
    blocks: [
      { type: 'paragraph', content: 'Hey,' },
      {
        type: 'paragraph',
        content:
          "Someone asked to add this address to the answerLoops newsletter. If that was you, confirm below and you'll hear from us when there's an integration guide or something else worth reading.",
      },
      { type: 'button', label: 'Confirm my signup', href: confirmUrl },
      { type: 'smallprint', content: "If this wasn't you, ignore this email and nothing will happen. The link expires in 48 hours." },
    ],
  })
}
