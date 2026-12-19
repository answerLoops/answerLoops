import { NextRequest, NextResponse } from 'next/server'
import { getCanariesCore } from '@/lib/agent/core'
import { authenticateAgentRequest, withHeaders } from '@/lib/agent/http'
import { TOOL_SCOPES } from '@/lib/agent/scopes'

/**
 * GET /api/v1/agent/kb/canaries
 * REST counterpart to the MCP get_canaries tool: the workspace's canary
 * questions and each one's latest result.
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateAgentRequest(req, TOOL_SCOPES.get_canaries)
  if ('response' in auth) return auth.response

  const result = await getCanariesCore(auth.orgId)
  if (!result.ok) return withHeaders(NextResponse.json({ error: { message: result.error } }, { status: 400 }), auth.rateLimitHeaders)
  return withHeaders(NextResponse.json(result.data), auth.rateLimitHeaders)
}
