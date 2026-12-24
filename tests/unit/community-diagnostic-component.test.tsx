// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { CommunityDiagnostic, EXAMPLE_ANSWER, questionTitle } from '@/components/marketing/community-diagnostic'
import type { DiagnosticResult } from '@/lib/marketing/diagnostic/types'
const questionUrl='https://github.com/example/project/issues/2'
const quote='The recordings are available under Resources.'
const result: DiagnosticResult = { question:'Where are recordings?',questionUrl,sampled:8,sampleLabel:'GitHub issues',sourceUrl:'https://github.com/example/project/issues',sourcePlatform:'github',questionsFound:3,answer:'Open **Resources** and run `example`.',source:{url:'https://example.org/help',title:'Guide',excerpt:'## Resources\n'+quote,quote},review:'checked',insights:{replySampleSize:3,noReplyAfterDay:1,noReplyEligible:2,firstReplySampleSize:2,medianFirstReplyMinutes:120,oldestNoReply:{question:'Where are recordings?',url:questionUrl,ageHours:72}} }
const mockFetch=(r:unknown=result)=>{const fetch=vi.fn().mockResolvedValue(Response.json(r));vi.stubGlobal('fetch',fetch);return fetch}
function choose(name='GitHub'){fireEvent.click(screen.getByRole('button',{name}))}
function enterPublic(){choose();fireEvent.change(screen.getByRole('textbox',{name:/Repository or discussion link/}),{target:{value:'https://github.com/example/project'}})}
function enterPrivate(name='Discord'){choose(name);fireEvent.change(screen.getByRole('textbox',{name:/A real question/}),{target:{value:'Where are recordings?'}});fireEvent.change(screen.getByRole('textbox',{name:/Published guide link/}),{target:{value:'https://example.org/help'}})}
function submit(){fireEvent.submit(document.querySelector('form')!)}
afterEach(()=>{cleanup();vi.unstubAllGlobals()})

describe('platform-first community preview',()=>{
 it('starts with real supported channel selection and no network request',()=>{const fetch=mockFetch();render(<CommunityDiagnostic/>);expect(screen.getByText('Where does your community ask questions?')).toBeTruthy();for(const name of ['Discord','Slack','GitHub','Discourse','Circle','Telegram','Email','Google Chat','Website chat','Other'])expect(screen.getByRole('button',{name})).toBeTruthy();expect(fetch).not.toHaveBeenCalled()})
 it('runs one public request and shows one ticket with its draft, source and approval',async()=>{
  const fetch=mockFetch();const {container}=render(<CommunityDiagnostic startHref="/start-trial"/>);const shell=container.querySelector('.community-diagnostic');enterPublic();submit()
  const ticket=await screen.findByRole('article',{name:'Ticket preview'})
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({intent:'preview',platform:'github',communityUrl:'https://github.com/example/project'})
  expect(ticket).toHaveTextContent('Ticket · GitHub');expect(screen.getByRole('link',{name:'Where are recordings?'})).toHaveAttribute('href',questionUrl)
  expect(container.querySelector('.diagnostic-markdown strong')?.textContent).toBe('Resources');expect(container.querySelector('.diagnostic-markdown code')?.textContent).toBe('example')
  expect(screen.getByText('Source: Guide')).toBeTruthy();expect(container.querySelector('.diagnostic-evidence blockquote')).toHaveTextContent(quote);expect(screen.getByRole('link',{name:'Open the guide'})).toHaveAttribute('href','https://example.org/help')
  const step=()=>container.querySelector('.diagnostic-steps [aria-current=step]')?.textContent
  expect(step()).toBe('Drafted');fireEvent.click(screen.getByRole('button',{name:'Approve'}));expect(step()).toBe('Approved')
  expect(screen.getByRole('status')).toHaveTextContent('Approved in this preview. Nothing was posted. Once connected, the reply goes to GitHub')
  fireEvent.click(screen.getByRole('button',{name:'Undo'}));expect(step()).toBe('Drafted')
  expect(screen.getByRole('link',{name:'Connect GitHub in your free trial'})).toHaveAttribute('href','/start-trial');expect(container.querySelector('.community-diagnostic')).toBe(shell);expect(fetch).toHaveBeenCalledTimes(1)
 })
 it('shows the guide a trusted reply linked when there is no draft, without claiming to have written one',async()=>{
  const linkedGuide={question:'How do I export recordings?',questionUrl:'https://github.com/example/project/issues/5',ageHours:96,publicReplies:2,guide:{url:'https://example.org/export',title:'Exporting recordings'},accepted:true,threads:3}
  for(const [accepted,label,step] of [[true,'The accepted reply linked this guide','Resolved'],[false,'A team reply linked this guide','New']] as const){
   mockFetch({...result,answer:null,source:null,review:'no-source',linkedGuide:{...linkedGuide,accepted}});const {container}=render(<CommunityDiagnostic startHref="/start-trial"/>);enterPublic();submit()
   await screen.findByText(label);expect(screen.getByRole('link',{name:'Exporting recordings'})).toHaveAttribute('href','https://example.org/export');expect(screen.getByRole('link',{name:'How do I export recordings?'})).toHaveAttribute('href',linkedGuide.questionUrl)
   expect(screen.getByText('Asked 4 days ago · 2 public replies'+(accepted?' · Answer accepted':''))).toBeTruthy();expect(screen.getByText('In 3 of the threads we read, a trusted reply pointed to a published guide.')).toBeTruthy()
   expect(container.querySelector('.diagnostic-steps [aria-current=step]')?.textContent).toBe(step);expect(screen.queryByRole('button',{name:'Approve'})).toBeNull();expect(screen.queryByText(/Draft from/)).toBeNull();cleanup()
  }
 })
 it('never shows an answered question as new, and claims a missing guide only after reading guides',async()=>{
  const seen={text:'Where are recordings?',url:questionUrl,publicReplies:3,ageHours:72,acceptedAnswer:true},gap=/didn’t find a published guide/,unread=/couldn’t read enough of your published guides/
  const answered={...result,answer:null,source:null,review:'no-source',acceptedAnswer:true},listed={...answered,question:null,questionUrl:null,acceptedAnswer:undefined,review:'no-question',observedQuestions:[seen]}
  for(const [reply,says,not] of [[{...answered,guidesRead:13},gap,unread],[{...listed,guidesRead:13},gap,unread],[{...listed,guidesRead:0},unread,gap],[{...listed,guidesRead:2,guideDiscoveryIncomplete:true},unread,gap]] as const){
   mockFetch(reply);const {container}=render(<CommunityDiagnostic/>);enterPublic();submit();await screen.findByText('Already answered in the thread')
   expect(screen.getByText(says)).toBeTruthy();expect(screen.queryByText(not)).toBeNull();expect(screen.getByText(/Answer accepted/)).toBeTruthy();expect(screen.queryByText(/won’t guess/)).toBeNull()
   expect([...container.querySelectorAll('.diagnostic-steps .reached')].map(li=>li.textContent)).toEqual(['New','Resolved']);cleanup()
  }
 })
 it('shows the question without forum status tags or form labels, and leaves other brackets alone',()=>{
  for(const [raw,shown] of [['GForm >3.0 DatePicker [RESOLVED]','GForm >3.0 DatePicker'],['[Solved] Login loops','Login loops'],['Title: Scraping metrics: is it supported?','Scraping metrics: is it supported?'],['How do I use list[0]?','How do I use list[0]?'],['Why is my ticket marked solved?','Why is my ticket marked solved?'],['[RESOLVED]','[RESOLVED]']])expect(questionTitle(raw)).toBe(shown)
 })
 it('prefers a draft over a linked guide',async()=>{mockFetch({...result,linkedGuide:{question:'Other?',questionUrl,guide:{url:'https://example.org/x',title:'Other guide'},accepted:true,threads:1}});render(<CommunityDiagnostic/>);enterPublic();submit();await screen.findByText('Draft from your guides');expect(screen.queryByText('Other guide')).toBeNull()})
 it('states one observation, and none when the sample is too small',async()=>{
  for(const [insights,text] of [[result.insights,'1 of 2 questions we read had no public reply after a day.'],[{...result.insights,noReplyAfterDay:0,firstReplySampleSize:5},'First replies took about 2.0 hrs, across 5 questions we read.'],[{...result.insights,noReplyAfterDay:0},null]] as const){
   mockFetch({...result,insights});const {container}=render(<CommunityDiagnostic/>);enterPublic();submit();await screen.findByText('Draft from your guides');expect(container.querySelector('.diagnostic-fact')?.textContent??null).toBe(text);cleanup()
  }
 })
 it('sends Discourse platform and optional guide in one call',async()=>{const fetch=mockFetch();render(<CommunityDiagnostic/>);choose('Discourse');fireEvent.change(screen.getByRole('textbox',{name:/Public Discourse forum link/}),{target:{value:'https://community.example.org'}});fireEvent.change(screen.getByRole('textbox',{name:/Published guide link/}),{target:{value:'https://example.org/help'}});submit();await screen.findByText('Draft from your guides');expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({intent:'preview',platform:'discourse',communityUrl:'https://community.example.org',docsUrl:'https://example.org/help'})})
 it('makes private connected channels honest and sends no private conversation URL',async()=>{const fetch=mockFetch();render(<CommunityDiagnostic startHref="/start-trial"/>);enterPrivate();expect(screen.getByText(/Discord conversations require a connected workspace/)).toBeTruthy();expect(screen.queryByRole('textbox',{name:/community link/i})).toBeNull();submit();await screen.findByText('Draft from your guides');expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({intent:'preview',question:'Where are recordings?',docsUrl:'https://example.org/help'});expect(screen.getByRole('link',{name:'Connect Discord in your free trial'})).toBeTruthy();expect(document.querySelector('.diagnostic-fact')).toBeNull()})
 it('supports a question without a guide and preserves an actionable ticket',async()=>{const fetch=mockFetch({...result,questionUrl:null,answer:null,source:null,review:'no-source',sampled:0,insights:undefined});render(<CommunityDiagnostic/>);choose('Discord');fireEvent.change(screen.getByRole('textbox',{name:/A real question/}),{target:{value:'Where are recordings?'}});submit();await screen.findByText('No draft for this one');expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({intent:'preview',question:'Where are recordings?'});expect(screen.getByRole('article',{name:'Ticket preview'})).toHaveTextContent('Where are recordings?')})
 it('prefers a fully checked draft to an earlier partial draft',async()=>{const partial={...result,question:'Different partial question?',questionUrl:'https://github.com/example/project/issues/8',review:'partial' as const};mockFetch({...result,answers:[partial,result]});render(<CommunityDiagnostic/>);enterPublic();submit();await screen.findByText('Draft from your guides');expect(screen.getByRole('link',{name:'Where are recordings?'})).toHaveAttribute('href',questionUrl);expect(screen.queryByText('Partial draft from your guides')).toBeNull()})
 it('shows the open question the service picked, not the oldest one in the sample',async()=>{const open='https://github.com/example/project/issues/9';mockFetch({...result,question:'How do I connect a database?',questionUrl:open,publicReplies:0,ageHours:96,answer:null,source:null,review:'no-source',answers:[],insights:{...result.insights!,oldestNoReply:{question:'Very old question?',url:'https://github.com/example/project/issues/2',ageHours:9000}}});render(<CommunityDiagnostic/>);enterPublic();submit();await screen.findByText('How do I connect a database?');expect(screen.getByRole('link',{name:'How do I connect a database?'})).toHaveAttribute('href',open);expect(screen.getByText('Asked 4 days ago · No public reply')).toBeTruthy();expect(screen.queryByText('Very old question?')).toBeNull()})
 it('shows the checked example whenever there is no draft from the visitor’s own community',async()=>{
  const example=()=>screen.queryByRole('complementary',{name:'Example answer'})
  render(<CommunityDiagnostic/>);expect(example()).toHaveTextContent(EXAMPLE_ANSWER.answer)
  expect(screen.getByRole('link',{name:EXAMPLE_ANSWER.source.title})).toHaveAttribute('href',EXAMPLE_ANSWER.source.url)
  // Website chat and unsupported platforms have no approval step to describe.
  choose('Website chat');expect(example()).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Change'}));choose('Other');expect(example()).toBeNull();cleanup()
  const nothing={answer:null,source:null,answers:[]}
  for(const [r,shown] of [[{...result,...nothing,review:'no-source'},true],[{...result,...nothing,review:'no-question',question:null,questionUrl:null},true],[result,false]] as const){
   mockFetch(r);render(<CommunityDiagnostic/>);enterPublic();submit();await screen.findByText('Your community preview');expect(Boolean(example())).toBe(shown);cleanup()
  }
 })
 it('links to the example from the first screen and from the paste-a-question screen',async()=>{
  const scrollTo=vi.spyOn(HTMLElement.prototype,'scrollTo').mockImplementation(()=>{}),open=()=>fireEvent.click(screen.getByRole('button',{name:'see an example answer'}))
  render(<CommunityDiagnostic/>);open();expect(scrollTo).toHaveBeenCalledTimes(1);cleanup()
  mockFetch({...result,answer:null,source:null,answers:[],review:'no-question',question:null,questionUrl:null});render(<CommunityDiagnostic/>);enterPublic();submit()
  await screen.findByText('See how we’d handle a real question');scrollTo.mockClear();open();expect(scrollTo).toHaveBeenCalledTimes(1);scrollTo.mockRestore()
 })
 it('quotes the example’s documentation page word for word',()=>{
  const [path,anchor]=EXAMPLE_ANSWER.source.url.split('#'),page=readFileSync(`content${path}.mdx`,'utf8')
  const section=page.split(/^#{2,3} /m).find(s=>s.split('\n')[0].toLowerCase().replace(/ /g,'-')===anchor)!
  expect(section).toContain(EXAMPLE_ANSWER.quote);expect(section).toContain('is off by default for newly connected channels')
  expect(page).toContain(`title: ${EXAMPLE_ANSWER.source.title}\n`)
 })
 it('keeps the visitor’s question and links out of click analytics',async()=>{
  mockFetch();render(<CommunityDiagnostic/>);enterPublic();expect(document.querySelector('form input')!.closest('.ph-no-capture')).toBeTruthy()
  submit();expect((await screen.findByRole('article',{name:'Ticket preview'})).closest('.ph-no-capture')).toBeTruthy()
 })
 it('labels current beta channels',()=>{render(<CommunityDiagnostic/>);choose('Circle');expect(screen.getByText('Supported · beta')).toBeTruthy()})
 it('does not promise native postback to an unsupported platform',async()=>{mockFetch();render(<CommunityDiagnostic startHref="/start-trial"/>);enterPrivate('Other');expect(screen.getByText(/Native replies require a supported integration/)).toBeTruthy();submit();await screen.findByText('Draft from your guides');expect(screen.queryByRole('button',{name:'Approve'})).toBeNull();expect(screen.getByRole('link',{name:'See supported integrations'})).toHaveAttribute('href','/docs/integrations');expect(screen.queryByText(/Connect Other/)).toBeNull()})
 it('does not imply website chat requires approval',async()=>{mockFetch();render(<CommunityDiagnostic startHref="/start-trial"/>);enterPrivate('Website chat');submit();await screen.findByText('Draft from your guides');expect(screen.queryByRole('button',{name:'Approve'})).toBeNull();expect(screen.getByRole('link',{name:'Try website chat'})).toBeTruthy()})
 it('shows actual streamed findings before the draft and uses a single request',async()=>{const encoder=new TextEncoder();let controller!:ReadableStreamDefaultController<Uint8Array>;const stream=new ReadableStream<Uint8Array>({start(c){controller=c}});const fetch=vi.fn().mockResolvedValue(new Response(stream,{headers:{'Content-Type':'application/x-ndjson'}}));vi.stubGlobal('fetch',fetch);render(<CommunityDiagnostic/>);enterPublic();submit();controller.enqueue(encoder.encode(JSON.stringify({type:'progress',progress:{stage:'community',sampled:8,sampleLabel:'GitHub issues',sourceUrl:result.sourceUrl,sourcePlatform:'github',questionsFound:3,insights:result.insights,questions:[{text:'Where are recordings?',url:questionUrl}]}})+'\n'));await screen.findByText('Recent questions from your community');expect(screen.getByRole('link',{name:'Where are recordings?'})).toHaveAttribute('href',questionUrl);controller.enqueue(encoder.encode(JSON.stringify({type:'result',result})+'\n'));controller.close();await screen.findByText('Draft from your guides');expect(fetch).toHaveBeenCalledTimes(1)})
 it('falls back to a question we read, and never says the community had none',async()=>{
  const seen=[{text:'Answered already?',url:'https://github.com/example/project/issues/7',publicReplies:2},{text:'Where are recordings?',url:questionUrl,publicReplies:0,ageHours:72}]
  mockFetch({...result,question:null,questionUrl:null,answer:null,source:null,review:'no-question',answers:[],observedQuestions:seen});render(<CommunityDiagnostic startHref="/start-trial"/>);enterPublic();submit()
  await screen.findByText('No draft for this one');expect(screen.getByRole('link',{name:'Where are recordings?'})).toHaveAttribute('href',questionUrl);expect(screen.getByText('Asked 3 days ago · No public reply')).toBeTruthy();expect(screen.queryByText(/We read 8/)).toBeNull();expect(screen.queryByRole('button',{name:'Approve'})).toBeNull()
  expect(screen.getByRole('link',{name:'Connect GitHub in your free trial'})).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:/Add a guide/}));expect(screen.getByRole('textbox',{name:/Repository or discussion link/})).toHaveValue(questionUrl)
 })
 it('invites a real question when the community has none to show, and runs it',async()=>{
  const none={...result,sampled:24,questionsFound:undefined,insights:undefined,observedQuestions:[],question:null,questionUrl:null,answer:null,source:null,review:'no-question',answers:[]}
  const fetch=vi.fn().mockResolvedValueOnce(Response.json(none)).mockResolvedValueOnce(Response.json(result));vi.stubGlobal('fetch',fetch)
  render(<CommunityDiagnostic startHref="/start-trial"/>);enterPublic();submit()
  await screen.findByText('See how we’d handle a real question')
  expect(screen.getByText(/We read 24 GitHub issues but couldn’t pick out a question to show you/)).toBeTruthy()
  expect(screen.getByRole('link',{name:/Connect GitHub in your free trial/})).toHaveAttribute('href','/start-trial')
  fireEvent.change(screen.getByRole('textbox',{name:/A real question/}),{target:{value:'Where are recordings?'}});submit()
  await screen.findByText('Draft from your guides')
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({intent:'preview',question:'Where are recordings?'})
 })
 it('offers a truthful fallback for inaccessible communities',async()=>{mockFetch({...result,sampled:0,questionsFound:undefined,insights:undefined,question:null,questionUrl:null,answer:null,source:null,review:'no-question',accessLimited:true,answers:[]});render(<CommunityDiagnostic/>);enterPublic();submit();await screen.findByText(/We couldn’t read this community publicly/);expect(screen.getByRole('textbox',{name:/A real question/})).toBeTruthy()})
 it('says where the draft came from, and does not show one that only repeats a reply',async()=>{
  const guide=result.source!,reply={...guide,url:'https://forum.example.org/t/7/4',title:'Accepted reply in this thread',kind:'community-reply' as const}
  for(const [sources,label] of [[[guide],'Draft from your guides'],[[reply,guide],'Draft from your guides and an earlier reply'],[[reply],'Already answered in the thread']] as const){
   const fetch=mockFetch({...result,source:sources[0],sources});render(<CommunityDiagnostic startHref="/start-trial" followupEnabled/>);enterPublic();submit();await screen.findByText(label)
   if(sources.length===2)expect(screen.getByRole('link',{name:'Open the reply'})).toHaveAttribute('href',reply.url)
   if(label==='Already answered in the thread'){
    expect(document.querySelector('.diagnostic-markdown')).toBeNull();expect(screen.queryByRole('button',{name:'Approve'})).toBeNull()
    // The follow-up must not say a guide was checked either.
    fireEvent.click(screen.getByRole('button',{name:'Get help'}));fireEvent.change(document.querySelector('input[type=email]')!,{target:{value:'a@example.org'}});submit()
    await vi.waitFor(()=>expect(fetch).toHaveBeenCalledTimes(2));const lead=JSON.parse(fetch.mock.calls[1][1].body);expect(lead.docsUrl).toBeUndefined();expect(lead.review).toBe('needs-human')
   }
   cleanup();vi.unstubAllGlobals()
  }
 })
 it('does not show a withheld draft',async()=>{mockFetch({...result,review:'needs-human',answer:'Unsupported workaround'});render(<CommunityDiagnostic/>);enterPublic();submit();await screen.findByText('No draft for this one');expect(screen.queryByText('Unsupported workaround')).toBeNull()})
 it('shows partial evidence but requires editing before approval',async()=>{mockFetch({...result,review:'partial',unanswered:'Confirm availability.'});render(<CommunityDiagnostic/>);enterPublic();submit();await screen.findByText('Partial draft from your guides');expect(screen.getByText('Confirm availability.')).toBeTruthy();expect(screen.queryByRole('button',{name:'Approve'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Edit'}));fireEvent.change(screen.getByRole('textbox',{name:'Edit the draft'}),{target:{value:''}});expect(screen.getByRole('button',{name:'Approve edited draft'})).toBeDisabled()})
 it('preserves form inputs on request failure and does not invent results',async()=>{const fetch=vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(Response.json(result));vi.stubGlobal('fetch',fetch);render(<CommunityDiagnostic/>);enterPublic();submit();expect(await screen.findByRole('alert')).toHaveTextContent('couldn’t connect');expect(screen.getByRole('textbox',{name:/Repository or discussion link/})).toHaveValue('https://github.com/example/project');expect(screen.queryByText('Draft from your guides')).toBeNull();submit();await screen.findByText('Draft from your guides')})
 it('passes only proof counts to the independent time-savings calculator',async()=>{mockFetch();render(<CommunityDiagnostic/>);enterPublic();submit();await screen.findByText('Draft from your guides');const listener=vi.fn();window.addEventListener('answerloops:diagnostic-savings',listener);fireEvent.click(screen.getByRole('link',{name:'Estimate time savings'}));expect(listener.mock.calls[0][0].detail).toEqual({checked:1,analyzed:1});window.removeEventListener('answerloops:diagnostic-savings',listener)})
})

describe('optional personal follow-up',()=>{
  it('shows the form only after a result and explicit next step, and sends only summary context',async()=>{
    const fetch=vi.fn().mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(Response.json({ok:true}))
    vi.stubGlobal('fetch',fetch)
    render(<CommunityDiagnostic followupEnabled startHref="/start-trial"/>)
    expect(screen.queryByRole('textbox',{name:'Your work email'})).toBeNull()
    enterPublic();submit();await screen.findByText('Draft from your guides')
    fireEvent.click(screen.getByRole('button',{name:'Get help'}))
    fireEvent.change(screen.getByRole('textbox',{name:'Your work email'}),{target:{value:'visitor@example.com'}})
    fireEvent.submit(screen.getByRole('textbox',{name:'Your work email'}).closest('form')!)
    await screen.findByText('Thanks! Your request is in.')
    const [url,init]=fetch.mock.calls[1]
    expect(url).toBe('/api/community-diagnostic-lead')
    expect(JSON.parse(init.body)).toMatchObject({email:'visitor@example.com',consent:true,platform:'GitHub',sampled:8,review:'checked',insights:{noReplyAfterDay:1,noReplyEligible:2,firstReplySampleSize:2,medianFirstReplyMinutes:120}})
    expect(JSON.parse(init.body)).not.toHaveProperty('question')
    expect(JSON.parse(init.body)).not.toHaveProperty('answer')
  })
  it('does not claim delivery after a failed send, and lets the visitor retry',async()=>{
    const fetch=vi.fn().mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(Response.json({error:'Could not deliver.'},{status:503})).mockResolvedValueOnce(Response.json({ok:true}))
    vi.stubGlobal('fetch',fetch)
    render(<CommunityDiagnostic followupEnabled/>);enterPrivate();submit();await screen.findByText('Draft from your guides')
    fireEvent.click(screen.getByRole('button',{name:'Get help'}))
    const field=screen.getByRole('textbox',{name:'Your work email'})
    fireEvent.change(field,{target:{value:'visitor@example.com'}})
    fireEvent.submit(field.closest('form')!)
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not deliver.')
    expect(field).toHaveValue('visitor@example.com')
    fireEvent.submit(field.closest('form')!)
    await screen.findByText('Thanks! Your request is in.')
  })
})
