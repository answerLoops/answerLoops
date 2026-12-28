'use client'

import { useCallback,useState,useEffect,useActionState,useRef,useTransition } from 'react'
import { useSearchParams,useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { DeflectionStatusBadge } from '@/components/ui/badge'
import { ToggleSwitch } from '@/components/ui/toggle-switch'
import { useToast, Toast, ReadOnlyRow } from '@/components/settings/shared'
import { isLikelyRootDomain } from '@/lib/email/domain-hints'
import type { DnsRecord } from '@/lib/email/domain'
import { saveEmailIntegrationAction,deleteEmailIntegrationAction,startEmailDomainVerificationAction,checkEmailDomainVerificationAction,removeEmailDomainAction,disconnectOauthAction,sendTestEmailAction } from '@/lib/actions/integrations'

interface EmailIntegration {
  id: number
  platform: string
  bot_token: string | null
  channel_ids: string[]
  escalation_role_id: string | null
  confidence_threshold: number | null
  auto_deflect_enabled: number
  enabled: number
  bot_secret?: string | null
  email_send_method: string
}

interface EmailDomain {
  id: number
  domain: string
  dkim_record_name: string | null
  dkim_record_value: string | null
  return_path_record_name: string | null
  return_path_record_value: string | null
  receiving_record_name: string | null
  receiving_record_value: string | null
  receiving_record_priority: number | null
  dmarc_suggestion: string | null
  status: 'pending' | 'verified' | 'failed'
  // Every record the domain needs, read live from the email service while
  // setup is pending. Absent when it could not be read, in which case the
  // three fields above are shown.
  records?: DnsRecord[]
}

// One registered support domain: the DNS records to add while it is pending,
// the connected state once verified, and its own check and remove actions.
function EmailDomainPanel({ emailDomain, onChanged }: { emailDomain: EmailDomain; onChanged: () => Promise<void> }) {
  const [copiedField, setCopiedField] = useState<string | null>(null)
  const [, startRemoveTransition] = useTransition()

  const [checkState, checkAction, checkPending] = useActionState(
    async (prev: unknown, fd: FormData) => {
      const result = await checkEmailDomainVerificationAction(prev, fd)
      if (!result?.error) await onChanged()
      return result
    },
    null
  )

  // Verification should not need a button press. While records are pending,
  // check as soon as the panel opens and then every 20 seconds; the check asks
  // the email service to look up the customer's DNS again. The panel flips to
  // connected by itself, and a failed attempt is silent because the next one
  // follows shortly. A single in-flight guard stops overlapping checks.
  const autoCheckBusy = useRef(false)
  const isPending = emailDomain.status === 'pending'
  const domainId = emailDomain.id
  useEffect(() => {
    if (!isPending) return
    let cancelled = false
    async function autoCheck() {
      if (autoCheckBusy.current) return
      autoCheckBusy.current = true
      try {
        const formData = new FormData()
        formData.set('domainId', String(domainId))
        const result = await checkEmailDomainVerificationAction(null, formData)
        if (!cancelled && !result?.error) await onChanged()
      } catch {
        // Retried on the next tick.
      } finally {
        autoCheckBusy.current = false
      }
    }
    autoCheck()
    const timer = setInterval(autoCheck, 20_000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
    // onChanged is redeclared every render; the interval only needs to restart
    // when the pending state or the domain changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPending, domainId])

  // The modal stays mounted while the action runs so its pending state and any
  // error remain visible. On success the domain disappears from the list,
  // which takes the modal with it.
  const [showRemoveDomainModal, setShowRemoveDomainModal] = useState(false)
  const [removeState, removeAction, removePending] = useActionState(
    async (prev: unknown, fd: FormData) => {
      const result = await removeEmailDomainAction(prev, fd)
      if (!result?.error) await onChanged()
      return result
    },
    null
  )

  function copy(field: string, value: string) {
    navigator.clipboard.writeText(value)
    setCopiedField(field)
    setTimeout(() => setCopiedField(null), 2000)
  }

  const records = setupRecords(emailDomain)
  const verifiedCount = records.filter((r) => r.status === 'verified').length

  return (
    <div className="space-y-2 rounded-lg border border-gray-100 bg-white/60 p-3">
      {emailDomain?.status === 'pending' && (
        <div className="space-y-2">
          <ReadOnlyRow label="Domain being set up" value={emailDomain.domain} />
          <div className="rounded-md border border-blue-100 bg-blue-50/60 p-3 space-y-2">
            <p className="text-xs font-medium text-gray-700">Add {records.length} DNS records</p>
            <ol className="text-xs text-gray-600 list-decimal pl-4 space-y-1 break-words">
              <li>
                Open the DNS settings for your domain wherever it is managed (usually your domain registrar) and add
                one record for each card below.
              </li>
              <li>
                For each record, copy the Type, Host and Value into the matching columns of your DNS provider&apos;s
                form. Some providers call Host &ldquo;Name&rdquo; and Value &ldquo;Target&rdquo; or &ldquo;Points to&rdquo;.
              </li>
              <li>
                Enter the Host exactly as shown. It is already relative to your root domain, so do not add the root
                domain on the end.
              </li>
              <li>Leave TTL on automatic, then come back here and select Check setup.</li>
            </ol>
          </div>
          <p className="text-xs text-gray-600" aria-live="polite">
            {verifiedCount} of {records.length} records found
            {verifiedCount < records.length && ' — records can take a few minutes, sometimes a few hours, to appear'}
          </p>
          {records.map((record, index) => (
            <DnsRecordCard
              key={`${record.purpose}-${record.type}-${record.name}-${index}`}
              step={index + 1}
              total={records.length}
              label={RECORD_PURPOSE_LABEL[record.purpose]}
              help={RECORD_PURPOSE_HELP[record.purpose]}
              record={record}
              copiedField={copiedField}
              onCopy={copy}
            />
          ))}
          {emailDomain.dmarc_suggestion && (
            <details className="text-xs text-gray-500">
              <summary className="cursor-pointer">Optional email security record</summary>
              <code className="mt-1 block font-mono break-all">{emailDomain.dmarc_suggestion}</code>
            </details>
          )}
          <form action={checkAction} className="space-y-2">
            <input type="hidden" name="domainId" value={emailDomain.id} />
            <p className="text-xs text-gray-500">
              We check automatically every few seconds, so you don&apos;t need to do anything after adding the records.
              You can also select Check setup to look right now. When all {records.length} are found, this panel changes
              to &ldquo;Your support email is connected&rdquo; and customers can start emailing{' '}
              <code className="font-mono break-all">support@{emailDomain.domain}</code>.
            </p>
            <Button type="submit" size="sm" variant="secondary" disabled={checkPending}>
              {checkPending ? 'Checking…' : 'Check setup'}
            </Button>
          </form>
          {(checkState as { error?: string } | null)?.error && (
            <p className="text-xs text-red-600">{(checkState as { error?: string }).error}</p>
          )}
          {!(checkState as { error?: string } | null)?.error &&
            (checkState as { status?: string } | null)?.status &&
            (checkState as { status?: string }).status !== 'verified' && (
              <p role="status" className="text-xs text-amber-700">
                Not connected yet. {verifiedCount} of {records.length} records were found. Check that the unmarked
                records match the cards above, then try again in a few minutes.
              </p>
            )}
        </div>
      )}

      {emailDomain?.status === 'verified' && (
        <div className="space-y-2">
          <ReadOnlyRow label="Connected domain" value={emailDomain.domain} />
          <div className="rounded-md border border-green-100 bg-green-50/60 p-3 space-y-1">
            <p className="text-xs font-medium text-green-800">Your support email is connected</p>
            <p className="text-xs text-green-700 break-all">
              Customers can email <code className="font-mono">support@{emailDomain.domain}</code>. Tickets will appear here,
              and replies will come from <code className="font-mono">support@{emailDomain.domain}</code> unless you
              connect a mailbox below, which sends them instead.
            </p>
          </div>
          <p className="text-xs text-gray-500 max-w-lg">
            Removing it deletes the domain from your email provider, not just from answerLoops, and
            cannot be undone — re-adding means verifying from scratch with new DNS records.
          </p>
          <Button
            size="sm"
            variant="danger"
            disabled={removePending}
            onClick={() => setShowRemoveDomainModal(true)}
          >
            Remove domain…
          </Button>
          {(removeState as { error?: string } | null)?.error && (
            <p className="text-xs text-red-600">{(removeState as { error?: string }).error}</p>
          )}
          {showRemoveDomainModal && (
            <RemoveDomainModal
              domain={emailDomain.domain}
              pending={removePending}
              error={(removeState as { error?: string } | null)?.error}
              onCancel={() => setShowRemoveDomainModal(false)}
              onConfirm={() => {
                // Left open while the action runs so the pending state and any
                // error stay visible; closed only once it has actually applied.
                startRemoveTransition(() => {
                  const formData = new FormData()
                  formData.set('domainId', String(emailDomain.id))
                  removeAction(formData)
                })
              }}
            />
          )}
        </div>
      )}
    </div>
  )
}

// "Use your own domain" section of EmailIntegrationCard: lists the support
// domains the workspace has registered, each with its own setup or connected
// state, and a form to add another.
function EmailDomainSection({ onVerified }: { onVerified: () => void }) {
  const [domains, setDomains] = useState<EmailDomain[] | undefined>(undefined)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [typedDomain, setTypedDomain] = useState('')
  const previousVerified = useRef(0)

  const reload = useCallback(async () => {
    setLoadError(null)
    try {
      const response = await fetch('/api/email-domain')
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data: EmailDomain[] | null = await response.json()
      const list = Array.isArray(data) ? data : []
      setDomains(list)
      // Tell the card when a domain has just become verified, not on every load.
      const verified = list.filter((d) => d.status === 'verified').length
      if (verified !== previousVerified.current) {
        previousVerified.current = verified
        onVerified()
      }
    } catch {
      // Keep the setup form usable when the status check is temporarily
      // unavailable. Previously this left the domain unset forever and
      // rendered a blank panel, making the first method choice appear broken.
      setDomains((current) => current ?? [])
      setLoadError('Could not check for an existing domain. You can still try adding one.')
    }
  }, [onVerified])

  // Mount-only: later reloads come from the panels after an action.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { reload() }, [])

  const [startState, startAction, startPending] = useActionState(
    async (prev: unknown, fd: FormData) => {
      const result = await startEmailDomainVerificationAction(prev, fd)
      if (!result?.error) {
        setTypedDomain('')
        await reload()
      }
      return result
    },
    null
  )

  if (domains === undefined) {
    return (
      <div className="rounded-lg bg-gray-50 border border-gray-100 p-3">
        <p className="text-xs text-gray-500">Loading domain setup…</p>
      </div>
    )
  }

  const hasDomains = domains.length > 0
  return (
    <div className="rounded-lg bg-gray-50 border border-gray-100 p-3 space-y-3">
      <p className="text-sm font-medium text-gray-700">Connect your support email</p>
      <p className="text-xs text-gray-500">
        Customers will email <code className="font-mono">support@yourdomain</code>. Their messages will become tickets here,
        and replies will be sent from <code className="font-mono">support@yourdomain</code> unless you connect a mailbox below.
        We recommend a support subdomain such as <code className="font-mono">help.yourcompany.com</code>: receiving mail
        points the domain&apos;s mail records at answerLoops, so a subdomain keeps your company mailboxes working.
        You can connect more than one, for example a separate subdomain for each community.
      </p>
      {loadError && <p className="text-xs text-amber-700">{loadError}</p>}

      {domains.map((domain) => (
        <EmailDomainPanel key={domain.id} emailDomain={domain} onChanged={reload} />
      ))}

      {hasDomains && <p className="text-xs font-medium text-gray-600">Add another support domain</p>}
      <form action={startAction} className="flex flex-wrap items-center gap-2">
        <input
          name="domain"
          type="text"
          value={typedDomain}
          onChange={(e) => setTypedDomain(e.target.value)}
          placeholder="help.yourcompany.com"
          aria-label="Support domain"
          className="flex-1 min-w-[10rem] rounded border border-gray-200 px-3 py-1.5 text-sm font-mono"
        />
        <Button type="submit" size="sm" disabled={startPending}>
          {startPending ? 'Starting setup…' : hasDomains ? 'Add domain' : 'Continue'}
        </Button>
      </form>
      {isLikelyRootDomain(typedDomain) && (
        <p role="note" className="text-xs text-amber-700 break-words">
          This looks like a root domain. If anyone at your company already receives email on it, customer mail setup
          will redirect that mail to answerLoops. Use a subdomain such as{' '}
          <code className="font-mono break-all">help.{typedDomain.trim().toLowerCase().replace(/^\./, '')}</code> to keep it safe.
        </p>
      )}
      {(startState as { error?: string } | null)?.error && (
        <p className="text-xs text-red-600">{(startState as { error?: string }).error}</p>
      )}
    </div>
  )
}

interface EmailOauthConnection {
  id: number
  mailbox_address: string
  provider: 'gmail' | 'outlook'
  status: 'connected' | 'disconnected'
}

const OAUTH_PROVIDER_LABEL: Record<EmailOauthConnection['provider'], string> = {
  gmail: 'Gmail',
  outlook: 'Outlook',
}

// What a person sees when the provider's consent flow sends them back with an
// error code. Unknown codes get a generic line instead of the raw code.
const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  access_denied: 'Permission was not granted, so nothing was connected.',
  cancelled: 'The connection was cancelled before it finished.',
  forbidden: 'Only an owner or admin can connect a mailbox.',
  invalid_state: 'That connection attempt expired. Please try again.',
  server_misconfigured: 'Connecting is not available on this deployment yet.',
  missing_send_permission:
    'The permission to send email was not ticked on the consent screen. Connect again and leave it ticked.',
  token_exchange_failed: 'The connection could not be completed. Please try again.',
}

export function oauthErrorMessage(code: string): string {
  return OAUTH_ERROR_MESSAGES[code] ?? 'The connection could not be completed. Please try again.'
}

// "Connect a mailbox" section of EmailIntegrationCard (Phases 2/3 of the
// email integration redesign) — connect is a real page redirect to the
// provider's consent screen (app/api/email/gmail|outlook/install), not a
// form action; only disconnect fits the useActionState pattern. At most one
// OAuth mailbox connection can exist per org (Gmail or Outlook, not both —
// email_oauth_connections.orgId is unique), so this shows either connect
// buttons for both providers, or the single connected/disconnected state.
// Reads gmail_connected/gmail_error/outlook_connected/outlook_error query
// params on mount to surface the callback's result.
function EmailOauthSection({ onConnected, onDisconnected }: { onConnected: () => void; onDisconnected: () => void }) {
  const [connection, setConnection] = useState<EmailOauthConnection | null | undefined>(undefined)
  const searchParams = useSearchParams()
  const { toastMessage, showToast } = useToast()
  const [, startDisconnectTransition] = useTransition()

  async function reload() {
    const data: EmailOauthConnection | null = await fetch('/api/email-oauth').then((r) => r.json())
    setConnection(data)
    if (data?.status === 'connected') onConnected()
  }

  // Mount-only. `reload` is redeclared every render and closes over the
  // `onConnected` prop, which the parent does not memoize — adding either to the
  // dep array re-runs this fetch on every parent render rather than once.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { reload() }, [])

  useEffect(() => {
    for (const provider of ['gmail', 'outlook'] as const) {
      const label = OAUTH_PROVIDER_LABEL[provider]
      if (searchParams.get(`${provider}_connected`)) showToast(`${label} connected`)
      const err = searchParams.get(`${provider}_error`)
      if (err) showToast(`${label} connect failed. ${oauthErrorMessage(err)}`)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  const [disconnectState, disconnectAction, disconnectPending] = useActionState(
    async (prev: unknown, fd: FormData) => {
      const result = await disconnectOauthAction(prev, fd)
      if (!result?.error) {
        setConnection(null)
        // The card header reads the configured method from the parent, which
        // only refetches when told to: without this it kept saying Connected
        // and Active after the mailbox was gone.
        onDisconnected()
      }
      return result
    },
    null
  )

  const [testState, testAction, testPending] = useActionState(sendTestEmailAction, null)
  const [, startTestTransition] = useTransition()

  if (connection === undefined) return null

  return (
    <div className="rounded-lg bg-gray-50 border border-gray-100 p-3 space-y-3">
      {toastMessage && <Toast message={toastMessage} />}
      <p className="text-xs font-medium text-gray-600">Connect a mailbox</p>
      <p className="text-xs text-gray-500">
        Choose the Gmail or Outlook mailbox that replies should be sent from — not your personal login. answerLoops only sends mail as this mailbox and never reads its inbox,
        so customer email still needs the domain above to reach answerLoops. It depends on the connection staying active.
        Only one mailbox can be connected at a time.
      </p>

      {connection === null && (
        <div className="flex flex-wrap items-center gap-2">
          <a href="/api/email/gmail/install">
            <Button type="button" size="sm">Connect Gmail</Button>
          </a>
          <a href="/api/email/outlook/install">
            <Button type="button" size="sm" variant="secondary">Connect Outlook</Button>
          </a>
        </div>
      )}

      {connection?.status === 'connected' && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-green-700">{OAUTH_PROVIDER_LABEL[connection.provider]} is connected</p>
          <ReadOnlyRow label={`${OAUTH_PROVIDER_LABEL[connection.provider]} mailbox`} value={connection.mailbox_address} />
          <p className="text-xs text-gray-500">Replies will be sent from this mailbox.</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={testPending}
              onClick={() => startTestTransition(() => { testAction(new FormData()) })}
            >
              {testPending ? 'Sending…' : 'Send test email'}
            </Button>
            <span className="text-xs text-gray-500">Sends a short message from this mailbox to itself.</span>
          </div>
          {(testState as { sentTo?: string } | null)?.sentTo && (
            <p className="text-xs text-green-700">
              Test email sent to <span className="break-all">{(testState as { sentTo: string }).sentTo}</span>. Check that inbox.
            </p>
          )}
          {(testState as { error?: string } | null)?.error && (
            <p className="text-xs text-red-600">{(testState as { error: string }).error}</p>
          )}
          <Button
            size="sm"
            variant="danger"
            disabled={disconnectPending}
            onClick={() => startDisconnectTransition(() => { disconnectAction(new FormData()) })}
          >
            {disconnectPending ? 'Disconnecting…' : 'Disconnect'}
          </Button>
          {(disconnectState as { error?: string } | null)?.error && (
            <p className="text-xs text-red-600">{(disconnectState as { error?: string }).error}</p>
          )}
        </div>
      )}

      {connection?.status === 'disconnected' && (
        <div className="space-y-2">
          <p className="text-xs text-red-600">
            {OAUTH_PROVIDER_LABEL[connection.provider]} connection to <span className="break-all">{connection.mailbox_address}</span> was
            lost — reconnect to resume sending from it.
          </p>
          <a href={`/api/email/${connection.provider}/install`}>
            <Button type="button" size="sm">Reconnect {OAUTH_PROVIDER_LABEL[connection.provider]}</Button>
          </a>
        </div>
      )}
    </div>
  )
}

const RECORD_PURPOSE_LABEL: Record<DnsRecord['purpose'], string> = {
  verify: 'Verify the domain',
  send: 'Authorize outgoing mail',
  receive: 'Receive customer emails',
}

const RECORD_PURPOSE_HELP: Record<DnsRecord['purpose'], string> = {
  verify: 'Proves you own this domain and signs the replies we send for you.',
  send: 'Lets us send replies from your domain so they reach the inbox, not spam.',
  receive: 'Routes email sent to your domain into your tickets.',
}

/**
 * The records to show. The live list from the email service is complete; the
 * three fields stored at registration are the fallback when it could not be
 * read, and only cover one record per purpose.
 */
function setupRecords(domain: EmailDomain): DnsRecord[] {
  if (domain.records && domain.records.length > 0) return domain.records
  const fallback: DnsRecord[] = []
  if (domain.dkim_record_name && domain.dkim_record_value) {
    fallback.push({ purpose: 'verify', type: 'TXT', name: domain.dkim_record_name, value: domain.dkim_record_value, priority: null, status: 'pending' })
  }
  if (domain.return_path_record_name && domain.return_path_record_value) {
    fallback.push({ purpose: 'send', type: 'MX', name: domain.return_path_record_name, value: domain.return_path_record_value, priority: 10, status: 'pending' })
  }
  if (domain.receiving_record_name && domain.receiving_record_value) {
    fallback.push({
      purpose: 'receive',
      type: 'MX',
      name: domain.receiving_record_name,
      value: domain.receiving_record_value,
      priority: domain.receiving_record_priority ?? 10,
      status: 'pending',
    })
  }
  return fallback
}

function DnsRecordCard({
  step,
  total,
  label,
  help,
  record,
  copiedField,
  onCopy,
}: {
  step: number
  total: number
  label: string
  help: string
  record: DnsRecord
  copiedField: string | null
  onCopy: (field: string, value: string) => void
}) {
  const key = `record-${step}`
  const fields: { id: string; name: string; value: string }[] = [
    { id: 'type', name: 'Type', value: record.type },
    { id: 'host', name: 'Host', value: record.name },
    ...(record.priority !== null ? [{ id: 'priority', name: 'Priority', value: String(record.priority) }] : []),
    { id: 'value', name: 'Value', value: record.value },
  ]
  return (
    <div
      role="group"
      aria-label={`Record ${step} of ${total}: ${label}`}
      className="rounded-md border border-gray-200 bg-white p-3 space-y-2"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-medium text-gray-700">
            Record {step} of {total} · {label}
          </p>
          <p className="text-xs text-gray-500">{help}</p>
        </div>
        {record.status === 'verified' ? (
          <span className="rounded-full bg-green-50 border border-green-100 px-2 py-0.5 text-[0.625rem] font-medium text-green-700">
            Found
          </span>
        ) : record.status === 'failed' ? (
          <span className="rounded-full bg-red-50 border border-red-100 px-2 py-0.5 text-[0.625rem] font-medium text-red-700">
            Not matching
          </span>
        ) : (
          <span className="rounded-full bg-gray-50 border border-gray-200 px-2 py-0.5 text-[0.625rem] font-medium text-gray-600">
            Not found yet
          </span>
        )}
      </div>
      <dl className="space-y-1.5">
        {fields.map((field) => (
          <div key={field.id} className="space-y-0.5">
            <dt className="text-[0.625rem] uppercase tracking-wide text-gray-400">{field.name}</dt>
            <dd className="flex items-start gap-2">
              <code className="flex-1 min-w-0 text-xs font-mono text-gray-900 bg-gray-50 border border-gray-200 rounded px-2 py-1.5 break-all">
                {field.value}
              </code>
              <button
                type="button"
                aria-label={`Copy ${field.name} for record ${step}`}
                onClick={() => onCopy(`${key}-${field.id}`, field.value)}
                className="shrink-0 rounded px-2 py-1 text-[0.625rem] font-medium bg-white border border-gray-200 text-gray-600 hover:bg-gray-50"
              >
                {copiedField === `${key}-${field.id}` ? '✓ Copied' : 'Copy'}
              </button>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/**
 * The two halves of email support, shown together because they are different
 * jobs.
 *
 * Receiving is the support domain: customers write to an address on it, and
 * that is the only way their email reaches answerLoops and becomes a ticket.
 * Sending is where replies come from. It defaults to support@ on that domain,
 * and a connected Gmail or Outlook mailbox replaces it. A mailbox never
 * brings mail in, so offering it as an alternative to the domain left people
 * with a connected channel that could not receive a single message.
 */
function EmailSetupSection({ onChanged }: { onChanged: () => void }) {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">1. Receive customer email</p>
        <EmailDomainSection onVerified={onChanged} />
      </div>
      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
          2. Send replies from your own mailbox <span className="font-normal normal-case tracking-normal">(optional)</span>
        </p>
        <EmailOauthSection onConnected={onChanged} onDisconnected={onChanged} />
      </div>
    </div>
  )
}

async function fetchEmailIntegration(): Promise<EmailIntegration | null> {
  const res = await fetch('/api/integrations')
  if (!res.ok) throw new Error(`integrations request failed (${res.status})`)
  const data: EmailIntegration[] = await res.json()
  if (!Array.isArray(data)) throw new Error('integrations response was not a list')
  return data.find((i) => i.platform === 'email') ?? null
}

export interface EmailSetup {
  /** A verified support domain: the only way customer email reaches answerLoops. */
  receiving: boolean
  /** A connected Gmail or Outlook mailbox that replies are sent from. */
  mailbox: boolean
}

// A verified domain is the evidence that mail can arrive; a connected mailbox
// is the evidence that replies go out from the company's own address. They are
// separate on purpose: a mailbox on its own cannot bring any email in. The
// webhook path leaves no trace to check, so it is deliberately not inferred.
export async function fetchEmailSetup(): Promise<EmailSetup> {
  const [domain, oauth] = await Promise.all([
    fetch('/api/email-domain').then((r) => r.json()).catch(() => null),
    fetch('/api/email-oauth').then((r) => r.json()).catch(() => null),
  ])
  const receiving = Array.isArray(domain) && domain.some((d: { status?: string }) => d?.status === 'verified')
  return { receiving, mailbox: oauth?.status === 'connected' }
}

export function EmailIntegrationCard() {
  const [integration, setIntegration] = useState<EmailIntegration | null | undefined>(undefined)
  const [editing, setEditing] = useState(false)
  // What is actually set up. Drives the status badge, because "enabled" and
  // "customer mail can actually arrive" are different questions: the badge
  // used to answer the first while appearing to answer the second.
  const [setup, setSetup] = useState<EmailSetup>({ receiving: false, mailbox: false })
  const { toastMessage, showToast } = useToast()
  const [, startDeleteTransition] = useTransition()
  const router = useRouter()

  const [saveState, saveAction, savePending] = useActionState(
    async (prev: unknown, fd: FormData) => {
      const result = await saveEmailIntegrationAction(prev, fd)
      if (result && !('error' in result && result.error)) {
        const updated = await fetch('/api/integrations').then((r) => r.json())
        setIntegration(updated.find((i: EmailIntegration) => i.platform === 'email') ?? null)
        setEditing(false)
        showToast('Email settings saved')
        router.refresh()
      }
      return result
    },
    null
  )

  const [deleteState, deleteAction, deletePending] = useActionState(
    async (prev: unknown, fd: FormData) => {
      const result = await deleteEmailIntegrationAction(prev, fd)
      if (!result?.error) { setIntegration(null); setEditing(false) }
      return result
    },
    null
  )

  async function reloadIntegration() {
    setIntegration(await fetchEmailIntegration())
  }

  async function reloadSetup() {
    setSetup(await fetchEmailSetup())
  }

  // Without this a failed request left the card on "Loading…" for good, with
  // nothing to click: the failure was swallowed and no state ever changed.
  const [loadFailed, setLoadFailed] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    Promise.all([fetchEmailIntegration(), fetchEmailSetup()])
      .then(([row, loaded]) => {
        if (cancelled) return
        setLoadFailed(false)
        setIntegration(row)
        setSetup(loaded)
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true)
      })
    return () => { cancelled = true }
  }, [loadAttempt])

  if (integration === undefined && loadFailed) {
    return (
      <div className="space-y-2 rounded-lg border border-gray-200 bg-white p-4">
        <p className="text-sm text-gray-700">We couldn&apos;t load your email settings.</p>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => { setLoadFailed(false); setLoadAttempt((n) => n + 1) }}
        >
          Try again
        </Button>
      </div>
    )
  }
  if (integration === undefined) return <p className="text-sm text-gray-400">Loading…</p>

  const connected = integration !== null && integration.enabled === 1
  return (
    <>
      {toastMessage && <Toast message={toastMessage} />}
      <div className="bg-white rounded-lg border border-gray-200 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 shrink-0 rounded-full bg-amber-100 flex items-center justify-center text-amber-600 text-sm font-bold">@</div>
            <div>
              <p className="text-sm font-medium text-gray-900">Email</p>
              <p className="text-xs text-gray-500">
                {!connected ? 'Not connected' : setup.receiving ? 'Connected' : setup.mailbox ? 'Sending only, no inbound mail yet' : 'Setup incomplete'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {/* Enabling the channel is not the same as mail being able to
                arrive. This read Active the moment the row existed, with no
                domain verified and no mailbox connected — claiming a working
                integration for one that could receive nothing. The webhook
                path leaves no trace to check, so it stays pending until a
                delivery method is provably in place. */}
            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                !connected ? 'bg-gray-100 text-gray-500'
                : setup.receiving ? 'bg-green-100 text-green-700'
                : 'bg-amber-100 text-amber-700'
            }`}>
              {!connected ? 'Inactive' : setup.receiving ? 'Active' : 'Needs setup'}
            </span>
            {connected && !editing && (
              <Button
                size="sm"
                variant="danger"
                disabled={deletePending}
                onClick={() => startDeleteTransition(() => { deleteAction(new FormData()) })}
              >
                {deletePending ? 'Removing…' : 'Disconnect'}
              </Button>
            )}
          </div>
        </div>

        {connected && (
          <EmailSetupSection
            onChanged={() => { reloadIntegration(); reloadSetup() }}
          />
        )}

        {connected && !editing && (
          <div className="rounded-lg bg-gray-50 border border-gray-100 px-3 py-2 divide-y divide-gray-100">
            <ReadOnlyRow label="Allowed senders" value={integration.channel_ids.join(', ') || '— (all senders)'} />
            {integration.escalation_role_id && (
              <ReadOnlyRow label="Escalation email" value={integration.escalation_role_id} />
            )}
            <ReadOnlyRow label="Confidence threshold" value={String(integration.confidence_threshold ?? 0.8)} />
            <div className="flex flex-col items-start gap-1 py-1 text-xs sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <span className="text-gray-500 shrink-0">Automatic replies</span>
              <DeflectionStatusBadge enabled={integration.auto_deflect_enabled === 1} />
            </div>
          </div>
        )}

        {connected && !editing && (
          <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
            Edit sender filters &amp; reply settings
          </Button>
        )}


        {/* Enabling the channel and tuning it are separate jobs, and mixing
            them put three optional fields in front of the only button that
            does anything. Sender filters, threshold and deflections are
            meaningless until mail has somewhere to arrive from, so on the way
            in this is a single action and those fields live where they already
            had an editor — "Edit sender filters & deflections", below. */}
        {!connected && (
          <form action={saveAction} className="space-y-3">
            <p className="text-xs text-gray-500">
              Turn on the email channel, then choose your company domain for inbound tickets or connect Gmail or
              Outlook for outbound replies. Sender filters and automatic reply settings come after.
            </p>
            <Button type="submit" disabled={savePending}>
              {savePending ? 'Setting up…' : 'Set up email'}
            </Button>
            {(saveState as { error?: string } | null)?.error && (
              <p className="text-xs text-red-600">{(saveState as { error?: string }).error}</p>
            )}
          </form>
        )}

        {editing && (
          <form key="edit" action={saveAction} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">
                Allowed sender addresses/domains <span className="text-gray-400 font-normal">(optional — leave blank to accept all)</span>
              </label>
              <input
                name="allowedSenders"
                type="text"
                defaultValue={integration?.channel_ids.join(', ') ?? ''}
                placeholder="example.com, partner@other.com"
                className="w-full rounded border border-gray-200 px-3 py-1.5 text-sm font-mono"
              />
              <p className="text-xs text-gray-400 mt-1">Accepts full email addresses or domains. Filters out noise from unknown senders.</p>
            </div>
            <hr className="border-gray-100" />
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">
                Escalation email <span className="text-gray-400 font-normal">(optional)</span>
              </label>
              <input
                name="escalationEmail"
                type="email"
                defaultValue={integration?.escalation_role_id ?? ''}
                placeholder="team@yourcompany.com"
                className="w-full rounded border border-gray-200 px-3 py-1.5 text-sm font-mono"
              />
              <p className="text-xs text-gray-400 mt-1">Referenced in replies when AI confidence is below threshold.</p>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">
                Confidence threshold <span className="text-gray-400 font-normal">(0–1, default 0.8)</span>
              </label>
              <input
                name="confidenceThreshold"
                type="number"
                min="0"
                max="1"
                step="0.05"
                defaultValue={integration?.confidence_threshold ?? 0.8}
                className="w-32 rounded border border-gray-200 px-3 py-1.5 text-sm font-mono"
              />
            </div>
            <div>
              <ToggleSwitch
                name="autoDeflectEnabled"
                label="Automatic replies"
                confirmLabel="Email"
                defaultChecked={integration?.auto_deflect_enabled === 1}
              />
              <p className="text-xs text-gray-400 mt-1">
                When off, high-confidence answers are held as drafts awaiting approval instead of posting automatically. Nothing is sent to the customer until your team approves a draft.
              </p>
            </div>
            {(saveState as { error?: string } | null)?.error && (
              <p className="text-xs text-red-600">{(saveState as { error?: string }).error}</p>
            )}
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={savePending}>
                {savePending ? 'Saving…' : connected ? 'Update' : 'Connect'}
              </Button>
              {editing && (
                <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
              )}
              {connected && (
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  disabled={deletePending}
                  onClick={() => startDeleteTransition(() => { deleteAction(new FormData()) })}
                >
                  {deletePending ? 'Removing…' : 'Disconnect'}
                </Button>
              )}
            </div>
          </form>
        )}

        {(deleteState as { error?: string } | null)?.error && (
          <p className="text-xs text-red-600">{(deleteState as { error?: string }).error}</p>
        )}
      </div>
    </>
  )
}

// Google Chat has no OAuth "add to workspace" flow like Slack/Discord —
// connecting is: generate a code here, a Workspace admin adds the app to a
// Chat space, then posts `/connect <code>` in that space. See
// lib/actions/integrations.ts's generateGoogleChatConnectCodeAction and
// app/api/google-chat/events/route.ts's pairing handler.

function RemoveDomainModal({
  domain,
  onConfirm,
  onCancel,
  pending,
  error,
}: {
  domain: string
  onConfirm: () => void
  onCancel: () => void
  pending: boolean
  error?: string
}) {
  const overlayRef = useRef<HTMLDivElement>(null)
  const [confirmName, setConfirmName] = useState('')

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm"
      onClick={(e) => { if (e.target === overlayRef.current) onCancel() }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="remove-domain-title"
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-2xl bg-white shadow-xl p-6 mx-4"
      >
        <div className="mb-1 flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-100">
            <svg className="h-5 w-5 text-red-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
            </svg>
          </div>
          {/* A domain is one unbreakable token, so it needs min-w-0 + break-all
              to wrap instead of forcing the dialog wider than the viewport. */}
          <h2 id="remove-domain-title" className="min-w-0 break-all text-base font-semibold text-gray-900">Remove {domain}</h2>
        </div>
        <p className="mt-3 break-all text-sm text-gray-600">
          This deletes the domain from your email provider, not just from answerLoops. Its DKIM and
          return-path records stop being recognised, and customer email sent to it no longer becomes
          tickets. Replies that went out from <code className="font-mono">support@{domain}</code> come from
          another of your verified domains instead, or from the platform-hosted sending address if this is your only one.
        </p>
        <p className="mt-3 text-sm text-gray-600">
          <span className="font-semibold text-gray-900">This cannot be undone.</span> Adding the domain
          back means verifying it from scratch — new DNS records at your registrar, and waiting for them
          to propagate before replies can send from it again.
        </p>
        <p className="mt-3 break-all text-sm text-gray-600">
          Type <span className="font-semibold text-gray-900">{domain}</span> to confirm.
        </p>
        <input
          type="text"
          value={confirmName}
          onChange={(e) => setConfirmName(e.target.value)}
          placeholder={domain}
          className="mt-2 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm font-mono focus:border-red-400 focus:outline-none"
        />
        {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={pending}>
            Cancel
          </Button>
          <button
            onClick={onConfirm}
            disabled={pending || confirmName.trim() !== domain}
            className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            {pending ? 'Removing…' : 'Remove domain'}
          </button>
        </div>
      </div>
    </div>
  )
}

