import { and, eq, isNull, ne, sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { users, memberships, orgs } from '@/lib/db/schema'
import { recordSignupContext } from '@/lib/auth/signup-context'
import { beginTrial } from '@/lib/auth/signup'
import { hasLegacyGoogleIdentityConflict } from '@/lib/auth/identity'
import { DEFAULT_WIDGET_LEAD_CAPTURE_MODE } from '@/lib/widget/lead-capture'

function pgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined
  const e = err as Record<string, unknown>
  if (typeof e.code === 'string') return e.code
  return pgErrorCode(e.cause)
}

export interface ProvisionOptions {
  /**
   * Whether a person with no account yet gets one. Sign-in passes false: a new
   * identity is only recorded once the person confirms they want an account
   * (lib/auth/pending-signup.ts), so choosing the wrong account in the
   * provider's chooser creates nothing. Defaults to true for that confirm step.
   */
  createIfMissing?: boolean
  signupContext?: string
}

/**
 * Resolves the account for a verified sign-in identity, updating what the
 * provider now reports, and creates the account and its first workspace when
 * `createIfMissing` allows it. Returns null only when there is no account and
 * creation was not allowed; in that case nothing was written.
 */
export async function provisionUser(
  email: string,
  name: string | null,
  image: string | null,
  provider: string,
  providerAccountId: string | null,
  options: ProvisionOptions & { createIfMissing: false },
): Promise<{ userId: number; orgId: number } | null>
export async function provisionUser(
  email: string,
  name: string | null,
  image: string | null,
  provider: string,
  providerAccountId: string | null,
  options?: ProvisionOptions,
): Promise<{ userId: number; orgId: number }>
export async function provisionUser(
  email: string,
  name: string | null,
  image: string | null,
  provider: string,
  providerAccountId: string | null,
  options: ProvisionOptions = {},
): Promise<{ userId: number; orgId: number } | null> {
  const createIfMissing = options.createIfMissing ?? true
  if (!providerAccountId || !providerAccountId.trim()) {
    throw new Error('providerAccountId is required for user provisioning')
  }
  if (!email || !email.trim()) {
    throw new Error('email is required for user provisioning')
  }

  const db = getDb()
  const signedInAt = new Date()
  const normalizedEmail = email.trim().toLowerCase()
  const trimmedAccountId = providerAccountId.trim()

  // Resolve returning user strictly by provider-scoped account identity.
  const [userByAccount] = await db
    .select({
      id: users.id,
      email: users.email,
      termsAcceptedAt: users.termsAcceptedAt,
      provider: users.provider,
      providerAccountId: users.providerAccountId,
    })
    .from(users)
    .where(and(eq(users.provider, provider), eq(users.providerAccountId, trimmedAccountId)))
    .limit(1)

  let resolvedUser: { id: number; termsAcceptedAt: Date | null } | null = null

  if (userByAccount) {
    if (provider === 'google' && await hasLegacyGoogleIdentityConflict(db, trimmedAccountId, userByAccount.id)) {
      throw new Error('Account identity conflicts with an existing user')
    }
    // Returning user with matching provider and account ID.
    // If primary verified email changed, verify the new email is not claimed by another user before updating.
    let emailToUpdate: string | undefined = undefined
    if (userByAccount.email?.toLowerCase() !== normalizedEmail) {
      const [emailCollision] = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            sql`lower(${users.email}) = ${normalizedEmail}`,
            ne(users.id, userByAccount.id),
          ),
        )
        .limit(1)
      if (emailCollision) {
        throw new Error('Email belongs to another user account')
      }
      emailToUpdate = normalizedEmail
    }

    const [updatedUser] = await db
      .update(users)
      .set({
        name: name ?? undefined,
        image: image ?? undefined,
        lastLoginAt: signedInAt,
        ...(emailToUpdate ? { email: emailToUpdate } : {}),
      })
      .where(and(
        eq(users.id, userByAccount.id),
        eq(users.provider, provider),
        eq(users.providerAccountId, trimmedAccountId),
        userByAccount.email === null ? isNull(users.email) : eq(users.email, userByAccount.email),
      ))
      .returning({ id: users.id, termsAcceptedAt: users.termsAcceptedAt })

    if (!updatedUser) throw new Error('Account identity changed during sign-in')
    resolvedUser = updatedUser
  } else {
    // Account ID not matched. Check existing email to prevent cross-provider collisions and preserve legacy accounts.
    const [userByEmail] = await db
      .select({
        id: users.id,
        email: users.email,
        termsAcceptedAt: users.termsAcceptedAt,
        provider: users.provider,
        providerAccountId: users.providerAccountId,
      })
      .from(users)
      .where(sql`lower(${users.email}) = ${normalizedEmail}`)
      .limit(1)

    if (provider === 'google' && await hasLegacyGoogleIdentityConflict(db, trimmedAccountId, userByEmail?.id ?? null)) {
      throw new Error('Account identity conflicts with an existing user')
    }

    if (userByEmail) {
      const existingProvider = userByEmail.provider ?? 'google'
      if (existingProvider !== provider) {
        throw new Error(`Email collision: account was created with ${existingProvider}`)
      }

      // Google may recreate an account with the same verified address and a new ID.
      if (provider === 'google' || userByEmail.providerAccountId === trimmedAccountId) {
        const [updatedUser] = await db
          .update(users)
          .set({
            provider,
            providerAccountId: trimmedAccountId,
            lastLoginAt: signedInAt,
            name: name ?? undefined,
            image: image ?? undefined,
            email: normalizedEmail,
          })
          .where(
            and(
              eq(users.id, userByEmail.id),
              sql`lower(${users.email}) = ${normalizedEmail}`,
              userByEmail.provider === null ? isNull(users.provider) : eq(users.provider, userByEmail.provider),
              userByEmail.providerAccountId === null
                ? isNull(users.providerAccountId)
                : eq(users.providerAccountId, userByEmail.providerAccountId),
            ),
          )
          .returning({ id: users.id, termsAcceptedAt: users.termsAcceptedAt })

        if (updatedUser) {
          resolvedUser = { id: updatedUser.id, termsAcceptedAt: updatedUser.termsAcceptedAt }
        } else {
          // Concurrent update: revalidate the resulting record.
          const [reloadedUser] = await db
            .select({
              id: users.id,
              email: users.email,
              provider: users.provider,
              providerAccountId: users.providerAccountId,
              termsAcceptedAt: users.termsAcceptedAt,
            })
            .from(users)
            .where(eq(users.id, userByEmail.id))
            .limit(1)

          if (
            reloadedUser &&
            reloadedUser.email?.toLowerCase() === normalizedEmail &&
            (reloadedUser.provider ?? 'google') === provider &&
            reloadedUser.providerAccountId === trimmedAccountId
          ) {
            resolvedUser = { id: reloadedUser.id, termsAcceptedAt: reloadedUser.termsAcceptedAt }
          } else {
            throw new Error('Account ID mismatch for existing user email')
          }
        }
      } else {
        throw new Error('Account ID mismatch for existing user email')
      }
    } else {
      // Brand new user. Until they have confirmed, nothing is written.
      if (!createIfMissing) return null
      // Insert row without email-based conflict updates.
      try {
        const [newUser] = await db
          .insert(users)
          .values({
            email: normalizedEmail,
            name,
            image,
            provider,
            providerAccountId: trimmedAccountId,
            lastLoginAt: signedInAt,
          })
          .returning({ id: users.id, termsAcceptedAt: users.termsAcceptedAt })

        resolvedUser = newUser
      } catch (insertError: unknown) {
        const isUniqueError = pgErrorCode(insertError) === '23505'

        if (!isUniqueError) {
          throw insertError
        }

        // Re-resolve the concurrent insert's winner by provider-scoped identity.
        const [winner] = await db
          .select({
            id: users.id,
            email: users.email,
            termsAcceptedAt: users.termsAcceptedAt,
            provider: users.provider,
            providerAccountId: users.providerAccountId,
          })
          .from(users)
          .where(and(eq(users.provider, provider), eq(users.providerAccountId, trimmedAccountId)))
          .limit(1)

        if (winner) {
          if (provider === 'google' && await hasLegacyGoogleIdentityConflict(db, trimmedAccountId, winner.id)) {
            throw new Error('Account identity conflicts with an existing user', { cause: insertError })
          }
          // Verify email ownership.
          if (winner.email?.toLowerCase() !== normalizedEmail) {
            const [emailCollision] = await db
              .select({ id: users.id })
              .from(users)
              .where(
                and(
                  sql`lower(${users.email}) = ${normalizedEmail}`,
                  ne(users.id, winner.id),
                ),
              )
              .limit(1)

            if (emailCollision) {
              throw new Error('Email belongs to another user account', { cause: insertError })
            }
          }

          const [updatedWinner] = await db
            .update(users)
            .set({ email: normalizedEmail, lastLoginAt: signedInAt })
            .where(and(
              eq(users.id, winner.id),
              eq(users.provider, provider),
              eq(users.providerAccountId, trimmedAccountId),
              winner.email === null ? isNull(users.email) : eq(users.email, winner.email),
            ))
            .returning({ id: users.id, termsAcceptedAt: users.termsAcceptedAt })
          if (!updatedWinner) throw new Error('Account identity changed during sign-in', { cause: insertError })
          resolvedUser = updatedWinner
        } else {
          // Check whether another account claimed the email.
          const [conflictingUser] = await db
            .select({
              id: users.id,
              provider: users.provider,
              providerAccountId: users.providerAccountId,
            })
            .from(users)
            .where(sql`lower(${users.email}) = ${normalizedEmail}`)
            .limit(1)

          if (conflictingUser) {
            const existingProvider = conflictingUser.provider ?? 'google'
            throw new Error(`Email collision: account was created with ${existingProvider}`, {
              cause: insertError,
            })
          }

          throw insertError
        }
      }
    }
  }

  const user = resolvedUser!

  // Resolve or create workspace in a transaction serialized per user.
  const provisioned = await db.transaction(async (tx) => {
    // Advisory xact lock serializes workspace creation for this user id so concurrent sign-ins
    // cannot race between checking existing membership and creating a workspace.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(8455, ${user.id})`)

    const [existing] = await tx
      .select({ orgId: memberships.orgId, role: memberships.role })
      .from(memberships)
      .where(eq(memberships.userId, user.id))
      .limit(1)

    if (existing) {
      const needsTrial = existing.role === 'owner' && user.termsAcceptedAt !== null
      return { userId: user.id, orgId: existing.orgId, needsTrial }
    }

    // New user: create a fresh org workspace.
    const [newOrg] = await tx
      .insert(orgs)
      .values({
        name: 'My Workspace',
        slug: `org-${user.id}-${Date.now()}`,
        widgetLeadCaptureMode: DEFAULT_WIDGET_LEAD_CAPTURE_MODE,
      })
      .returning({ id: orgs.id })

    await tx
      .insert(memberships)
      .values({ userId: user.id, orgId: newOrg.id, role: 'owner' })
      .onConflictDoNothing()

    if (createIfMissing && options.signupContext && !user.termsAcceptedAt) {
      await recordSignupContext(tx, options.signupContext, newOrg.id, normalizedEmail)
    }

    return { userId: user.id, orgId: newOrg.id, needsTrial: false }
  })

  if (provisioned.needsTrial) {
    await beginTrial({
      userId: user.id,
      orgId: provisioned.orgId,
      email: normalizedEmail,
      name,
      providerAccountId: trimmedAccountId,
      // Only an account that already has a workspace reaches here.
      trigger: 'existing-account',
    })
  }
  return { userId: provisioned.userId, orgId: provisioned.orgId }
}
