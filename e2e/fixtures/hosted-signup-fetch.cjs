// Loaded only by the hosted signup test server. The app still runs its real
// OAuth callbacks and AI SDK, including Postgres-backed metering and retrieval.
const fetchFromNetwork = globalThis.fetch
const helpAnswer = 'Open Settings, pick Notifications, and choose the Tuesday digest.'
const identity = /^(\d{12})$/

function githubEmail(id) {
  return `fresh-signup-${id}@example.test`
}

function providerError(message, status = 400) {
  return Response.json({ error: { message } }, { status })
}

function responsesStream(model) {
  const message = { id: 'fixture-reply', type: 'message', role: 'assistant' }
  const events = [
    {
      type: 'response.created',
      response: { id: 'fixture-response', created_at: Math.floor(Date.now() / 1000), model },
    },
    { type: 'response.output_item.added', output_index: 0, item: message },
    { type: 'response.output_text.delta', output_index: 0, item_id: message.id, delta: helpAnswer },
    {
      type: 'response.output_item.done',
      output_index: 0,
      item: { ...message, content: [{ type: 'output_text', text: helpAnswer, annotations: [] }] },
    },
    {
      type: 'response.completed',
      response: { usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 } },
    },
  ]
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.href === 'https://github.com/login/oauth/access_token') {
    const form = new URLSearchParams(await new Request(input, init).text())
    const code = form.get('code')
    if (!identity.test(code ?? '') || !form.has('code_verifier')) {
      return Response.json({ error: 'bad_verification_code' }, { status: 400 })
    }
    return Response.json({ access_token: `fixture:${code}`, token_type: 'bearer' })
  }

  if (url.origin === 'https://api.github.com' && ['/user', '/user/emails'].includes(url.pathname)) {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    const id = /^Bearer fixture:(\d{12})$/i.exec(headers.get('authorization') ?? '')?.[1]
    if (!id) return providerError('Expected the fixture OAuth identity', 401)
    return Response.json(url.pathname === '/user'
      ? { id: Number(id), login: `trial-${id}`, name: 'Avery Example' }
      : [{ email: githubEmail(id), primary: true, verified: true }])
  }

  if (url.href === 'https://api.openai.com/v1/embeddings') {
    const { input: texts } = await new Request(input, init).json()
    return Response.json({
      data: texts.map((_, index) => ({ index, embedding: [1, ...Array(1535).fill(0)] })),
      usage: { prompt_tokens: 100 },
    })
  }

  if (url.href === 'https://api.openai.com/v1/responses') {
    const body = await new Request(input, init).json()
    // A fixture must not supply the answer itself if the app failed to retrieve
    // the newly published content and pass it to the model.
    if (body.stream === true && JSON.stringify(body.input).includes(helpAnswer)) {
      return responsesStream(body.model)
    }
    return providerError('Fixture expected a streaming request grounded in the saved help article')
  }

  return fetchFromNetwork(input, init)
}
