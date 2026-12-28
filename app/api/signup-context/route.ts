import { asc, eq, lt } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { appOrigin } from '@/lib/site'
import { getDb } from '@/lib/db/drizzle'
import { signupContextEvents } from '@/lib/db/schema'
import {
  authenticateSignupContext, SIGNUP_CONTEXT_COOKIE, SIGNUP_CONTEXT_ID, SIGNUP_CONTEXT_MAX_AGE, signupContextEnabled,
} from '@/lib/auth/signup-context'

const headers = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' }

export async function GET(request: NextRequest) {
  const context = request.nextUrl.searchParams.get('context')
  if (context !== null) {
    const response = NextResponse.redirect(new URL('/login?new=1', appOrigin() ?? request.nextUrl))
    for (const [name, value] of Object.entries(headers)) response.headers.set(name, value)
    response.headers.set('Referrer-Policy', 'no-referrer')
    if (signupContextEnabled() && SIGNUP_CONTEXT_ID.test(context)) {
      response.cookies.set(SIGNUP_CONTEXT_COOKIE, context, {
        httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/',
        maxAge: SIGNUP_CONTEXT_MAX_AGE,
      })
    }
    return response
  }

  if (!authenticateSignupContext(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers })
  const db = getDb()
  await db.delete(signupContextEvents).where(lt(
    signupContextEvents.createdAt, new Date(Date.now() - SIGNUP_CONTEXT_MAX_AGE * 1000),
  ))
  const raw = request.nextUrl.searchParams.get('workspace')
  const workspaceId = raw === null ? null : Number(raw)
  if (workspaceId !== null && (!Number.isInteger(workspaceId) || workspaceId < 1 || workspaceId > 2147483647)) {
    return NextResponse.json({ error: 'Invalid workspace' }, { status: 400, headers })
  }
  const limit = Number(request.nextUrl.searchParams.get('limit') ?? 100)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return NextResponse.json({ error: 'Invalid limit' }, { status: 400, headers })
  }
  const events = await db.select().from(signupContextEvents)
    .where(workspaceId === null ? undefined : eq(signupContextEvents.workspaceId, workspaceId))
    .orderBy(asc(signupContextEvents.createdAt)).limit(limit)
  return NextResponse.json({ events }, { headers })
}

export async function DELETE(request: NextRequest) {
  if (!authenticateSignupContext(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers })
  const id = request.nextUrl.searchParams.get('id') ?? ''
  if (!SIGNUP_CONTEXT_ID.test(id)) return NextResponse.json({ error: 'Invalid event' }, { status: 400, headers })
  await getDb().delete(signupContextEvents).where(eq(signupContextEvents.id, id))
  return new NextResponse(null, { status: 204, headers })
}
