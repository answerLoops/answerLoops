'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, ArrowLeft, CheckCircle2, CircleAlert, ExternalLink, Globe2, LoaderCircle, MessageCircle, ShieldCheck, Ticket, Check, Link2, Mail, BarChart3, MessageSquare, Copy } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { MARKETED_CHANNELS } from '@/lib/marketing/channels'
import { IntegrationIcon } from './integration-icon'
import type { DiagnosticAnswer, DiagnosticInput, DiagnosticProgress, DiagnosticResult, DiagnosticSampleSource, DiagnosticSourcePlatform } from '@/lib/marketing/diagnostic/types'
import type { DiagnosticLead } from '@/lib/marketing/diagnostic/types'
import { createDiagnosticAgent, type DiagnosticAgentState } from './diagnostic-agent'

const sourcePlatformNames: Record<DiagnosticSourcePlatform,string> = {
  github:'GitHub',discourse:'Discourse',nodebb:'NodeBB',wordpress:'WordPress',website:'Website',x:'X',
}
const channels = MARKETED_CHANNELS.map(channel => ({...channel, label: channel.name==='AI Chat'?'Website chat':channel.name, beta:['Circle','Google Chat','Email'].includes(channel.name)}))
/** Say where the answer came from: published guides, replies in the community, or both. */
function draftOrigin(answer:DiagnosticAnswer):string{
  const sources=answer.sources?.length?answer.sources:answer.source?[answer.source]:[]
  const replies=sources.filter(s=>s.kind==='community-reply').length
  return !replies?'your guides':replies===sources.length?'an answer in your community':'your guides and community'
}
/** What to know before sending the draft, or that the community had already answered. */
function draftNote(answer:DiagnosticAnswer):string{
  const fromGuides=draftOrigin(answer)==='your guides'
  if(answer.acceptedAnswer&&fromGuides)return ' Your community already answered this one. This draft comes from your guides.'
  return fromGuides?'':' It uses a community reply, so check it’s still current.'
}
const platformOptions = [...channels, {name:'Other',label:'Other',color:'#64748b',href:'/docs/integrations',beta:false}]
const formatReply=(minutes:number)=>minutes<1?'Under 1 min':minutes<60?`${Math.round(minutes)} min`:minutes<1440?`${(minutes/60).toFixed(1)} hrs`:`${(minutes/1440).toFixed(1)} days`
const formatAge=(hours:number)=>hours>=8760?`${(hours/8760).toFixed(1)} years`:hours>=48?`${Math.floor(hours/24)} days`:`${hours} hours`

const isSupportedDraft=(a:DiagnosticAnswer)=>Boolean(a.answer&&a.source&&['checked','partial'].includes(a.review))

// Prefer a demonstrated answer, otherwise the open question the service picked.
function pickPreviewQuestion(result:DiagnosticResult|null):DiagnosticAnswer|null {
  if(!result)return null
  const candidates=[...(result.answers??[]),result]
  const draft=candidates.find(a=>a.review==='checked'&&isSupportedDraft(a))??candidates.find(isSupportedDraft)
  if(draft)return draft
  return candidates.find(a=>a.question)??result
}

function threadSummary(a:DiagnosticAnswer) {
  return [a.publicReplies===undefined?null:a.publicReplies===0?'No public reply observed':a.publicReplies+' public '+(a.publicReplies===1?'reply':'replies'),a.ageHours===undefined?null:'Posted '+formatAge(a.ageHours)+' ago',a.firstReplyMinutes===undefined?null:'First public reply: '+formatReply(a.firstReplyMinutes)].filter(Boolean).join(' · ')
}

function SampledSource({sourceUrl,sourcePlatform,sampled,sampleLabel}: DiagnosticSampleSource & {sampled:number;sampleLabel:string}) {
  if(!sourceUrl||sampled<=0)return null
  let url:URL
  try { url=new URL(sourceUrl) } catch { return null }
  if(url.protocol!=='https:'||url.username||url.password||url.port||!url.hostname.includes('.')) return null
  url.search='';url.hash=''
  const name=sourcePlatform==='github'&&/discussion/i.test(sampleLabel)?'GitHub Discussions':sourcePlatform?sourcePlatformNames[sourcePlatform]:undefined
  return <p className="diagnostic-sample diagnostic-sampled-source"><Globe2 size={14} aria-hidden="true"/><a className="diagnostic-source-link" href={url.href} target="_blank" rel="noreferrer">{name?name+' · ':''}{url.hostname} <ExternalLink size={12} aria-hidden="true" /></a></p>
}

function SampleInsights({sampled,sampleLabel,questionsFound,insights,sourceUrl,sourcePlatform}: Pick<DiagnosticResult,'sampled'|'sampleLabel'|'questionsFound'|'insights'|'sourceUrl'|'sourcePlatform'>) {
  if(!sampled)return null
  return <div className="diagnostic-insight diagnostic-sample-card">
    <div className="diagnostic-sample-top"><strong>What we found</strong><span>{sampled} {sampleLabel} sampled</span></div>
    <div className="diagnostic-metrics">
      {!!questionsFound&&<div><strong>{questionsFound}</strong><small>Likely support questions</small></div>}
      {insights&&<div><strong>{insights.noReplyEligible?`${insights.noReplyAfterDay} of ${insights.noReplyEligible}`:'—'}</strong><small>No public reply · at least 24h old</small></div>}
      {insights?.medianFirstReplyMinutes!==undefined&&<div><strong>{formatReply(insights.medianFirstReplyMinutes)}</strong><small>{insights.firstReplySampleSize===1?'First observed reply':'Median first public reply'} · {insights.firstReplySampleSize} observed</small></div>}
    </div>
    <SampledSource {...{sampled,sampleLabel,sourceUrl,sourcePlatform}}/>
    {insights?.oldestNoReply&&<a href={insights.oldestNoReply.url} target="_blank" rel="noreferrer">Longest without a public reply: {formatAge(insights.oldestNoReply.ageHours)} <ExternalLink size={12}/></a>}
    <small className="diagnostic-insight-note">Limited public sample, not total support volume. Replies don’t establish resolution or staff response.</small>
  </div>
}

// Checked by hand against the page it links to. The live preview depends on what
// a community has published; this shows what an answer looks like either way.
export const EXAMPLE_ANSWER={
  question:'Will the AI post in our community without approval?',
  answer:'Only if you turn that on. It’s off by default for newly connected channels, so each draft waits for your team to approve, edit or replace it.',
  quote:'While it is off, nothing is posted automatically, even for a high-confidence draft.',
  source:{title:'Automatic replies',url:'/docs/product/ai-deflection#automatic-deflections'},
}
function ExampleAnswer(){
  const {question,answer,quote,source}=EXAMPLE_ANSWER
  return <aside className="diagnostic-draft diagnostic-example" aria-label="Example answer">
    <div className="diagnostic-ticket-top"><span>Example from our own docs</span><span className="diagnostic-ticket-status">Waits for approval</span></div>
    <strong>{question}</strong><p>{answer}</p>
    <a className="diagnostic-source-link" href={source.url}>{source.title} <ArrowRight size={13}/></a>
    <details className="diagnostic-evidence"><summary>Evidence in the source</summary><blockquote>{quote}</blockquote></details>
  </aside>
}

export function CommunityDiagnostic({startHref,followupEnabled=false}: {startHref?:string;followupEnabled?:boolean} = {}) {
  const activeRun = useRef<ReturnType<typeof createDiagnosticAgent> | null>(null)
  const bodyRef=useRef<HTMLDivElement>(null)
  useEffect(() => () => { const agent = activeRun.current; activeRun.current = null; agent?.abortRun() }, [])
  const [platform,setPlatform]=useState('')
  const [manual,setManual]=useState(false)
  const [communityUrl,setCommunityUrl]=useState('')
  const [question,setQuestion]=useState('')
  const [docsUrl,setDocsUrl]=useState('')
  const [showGuide,setShowGuide]=useState(false)
  const [progress,setProgress]=useState<DiagnosticProgress[]>([])
  const [result,setResult]=useState<DiagnosticResult|null>(null)
  const [pending,setPending]=useState(false)
  const [error,setError]=useState('')
  const [decision,setDecision]=useState<'idle'|'editing'|'approved'|'dismissed'>('idle')
  const [draftEdit,setDraftEdit]=useState('')
  const [view,setView]=useState<'proof'|'insights'|'followup'>('proof')
  const [email,setEmail]=useState('')
  const [leadStatus,setLeadStatus]=useState<'idle'|'sending'|'sent'|'error'>('idle')
  const [leadError,setLeadError]=useState('')
  const [copyStatus,setCopyStatus]=useState('')
  const [copyFallback,setCopyFallback]=useState('')
  const estimate=useRef<DiagnosticLead['estimate']>(undefined)
  useEffect(()=>{
    const receive=(event:Event)=>{estimate.current=(event as CustomEvent<DiagnosticLead['estimate']>).detail}
    window.addEventListener('answerloops:diagnostic-estimate',receive)
    return ()=>window.removeEventListener('answerloops:diagnostic-estimate',receive)
  },[])
  function changeView(next:typeof view){setView(next);setCopyStatus('');setCopyFallback('');bodyRef.current?.scrollTo?.({top:0})}
  async function submitLead(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!result||leadStatus==='sending'||leadStatus==='sent')return
    setLeadStatus('sending');setLeadError('')
    const clean=(value?:string|null)=>{if(!value)return undefined;try{const url=new URL(value);url.search='';url.hash='';return url.href}catch{return undefined}}
    const request:DiagnosticLead={email:email.trim(),consent:true,platform,communityUrl:publicMode?clean(communityUrl):undefined,docsUrl:clean(docsUrl||(selected?.source?.kind?undefined:selected?.source?.url)),questionUrl:publicMode?clean(selected?.questionUrl):undefined,review:selected?.review??result.review,sampled:result.sampled,questionsFound:result.questionsFound,insights:publicMode&&result.insights?{noReplyAfterDay:result.insights.noReplyAfterDay,noReplyEligible:result.insights.noReplyEligible,firstReplySampleSize:result.insights.firstReplySampleSize,medianFirstReplyMinutes:result.insights.medianFirstReplyMinutes}:undefined,estimate:estimate.current}
    try{
      const response=await fetch('/api/community-diagnostic-lead',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)})
      const data=await response.json().catch(()=>null)
      if(!response.ok||data?.ok!==true)throw new Error(data?.error||'We couldn’t send your request. Please try again.')
      setLeadStatus('sent')
    }catch(err){setLeadError(err instanceof Error?err.message:'Please try again.');setLeadStatus('error')}
  }
  const selectedPlatform=platformOptions.find(p=>p.name===platform)
  const publicPlatform=platform==='GitHub'||platform==='Discourse'
  const publicMode=publicPlatform&&!manual
  const communityWorkflow=platform!=='Other'&&platform!=='AI Chat'
  const selected=pickPreviewQuestion(result)
  const hasDraft=Boolean(selected&&isSupportedDraft(selected))
  // Nothing to show from the community: invite a question instead.
  const inviting=Boolean(result&&!selected?.question)
  // The example describes replies in a connected channel, which these do not have.
  const example=communityWorkflow?<ExampleAnswer/>:null
  const exampleLink=<button type="button" className="diagnostic-example-link" onClick={()=>bodyRef.current?.scrollTo?.({top:bodyRef.current.scrollHeight,behavior:'smooth'})}>see an example answer</button>
  const community=progress.find(p=>p.stage==='community')
  const guides=progress.find(p=>p.stage==='guides')
  const drafting=progress.find(p=>p.stage==='drafting')
  const reviewing=progress.find(p=>p.stage==='reviewing')
  const status=reviewing?'Checking the draft against its sources…':drafting?'Preparing an answer from your guides…':community?'Looking for supporting documentation…':publicMode?'Reading your public community…':'Preparing your question…'

  function resetResult(){setResult(null);setProgress([]);setError('');setDecision('idle');setDraftEdit('');setView('proof');setEmail('');setLeadStatus('idle');setLeadError('');setCopyStatus('');setCopyFallback('');bodyRef.current?.scrollTo?.({top:0})}
  function selectPlatform(name:string){if(leadStatus==='sending')return;setPlatform(name);setManual(false);setCommunityUrl('');setQuestion('');setDocsUrl('');setShowGuide(false);resetResult()}
  function switchToQuestion(){if(selected?.question)setQuestion(selected.question);setManual(true);resetResult()}
  function retryGuide(){if(publicMode&&selected?.questionUrl){setCommunityUrl(selected.questionUrl);setShowGuide(true);resetResult()}else switchToQuestion()}
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(activeRun.current||!platform)return
    const fromCommunity=publicMode&&!inviting
    const input:DiagnosticInput=fromCommunity?{intent:'preview',platform:platform==='GitHub'?'github':'discourse',communityUrl:communityUrl.trim(),...(docsUrl.trim()?{docsUrl:docsUrl.trim()}:{})}:{intent:'preview',question:question.trim(),...(docsUrl.trim()?{docsUrl:docsUrl.trim()}:{})}
    if(fromCommunity&&!communityUrl.trim()||!fromCommunity&&!question.trim())return
    const agent=createDiagnosticAgent();activeRun.current=agent
    if(inviting)setManual(true)
    resetResult();setPending(true)
    try{
      await agent.runAgent({forwardedProps:{diagnosticInput:input}},{onStateChanged:({state})=>{if(activeRun.current===agent)setProgress((state as DiagnosticAgentState).progress??[])}})
      if(activeRun.current!==agent)return
      const state=agent.state as DiagnosticAgentState
      if(state.error)throw new Error(state.error)
      if(!state.result)throw new Error('The preview was interrupted. Your input is still here. Please try again.')
      setResult(state.result);setView('proof')
    }catch(err){if(activeRun.current===agent)setError(err instanceof Error?err.message:'The preview is temporarily unavailable. Please try again.')}
    finally{if(activeRun.current===agent){activeRun.current=null;setPending(false);bodyRef.current?.scrollTo?.({top:0})}}
  }
  async function copyPreview(kind:'ticket'|'draft'){
    if(!selected?.question)return
    const lines=kind==='ticket'?[
      'Support opportunity (preview only)', 'Platform: '+platform, selected.question,
      ...(publicMode&&selected.questionUrl?[selected.questionUrl,threadSummary(selected)]:[]),
      hasDraft?'Next: review the source-backed draft before replying.':'Next: check the current thread and investigate the question.'
    ]:[selected.answer??'',...(selected.review==='partial'?['Requires team input: '+(selected.unanswered??'Verify remaining details.')]:[]),
      'Sources:',...(selected.sources?.length?selected.sources:selected.source?[selected.source]:[]).map(source=>source.url)]
    const value=lines.filter(Boolean).join('\n')
    setCopyStatus('');setCopyFallback('')
    try{await navigator.clipboard.writeText(value);setCopyStatus(kind==='ticket'?'Ticket copied':'Draft copied')}
    catch{setCopyFallback(value);setCopyStatus('Select and copy the text below.')}
  }
  const trialLabel=platform==='AI Chat'?'Try website chat':`Connect ${platform} in your free trial`
  const savings=()=>window.dispatchEvent(new CustomEvent('answerloops:diagnostic-savings',{detail:{checked:selected?.review==='checked'?1:0,analyzed:selected?.question?1:0}}))

  const questionFields=<><label className="diagnostic-field">A real question your members ask<textarea required minLength={12} maxLength={1000} rows={2} value={question} onChange={e=>setQuestion(e.target.value)} placeholder="Where can I find the workshop recordings?"/><small>Leave out private or personal information.</small></label><label className="diagnostic-field">Add a public guide to try a draft (optional)<input aria-label="Published guide link" maxLength={1000} value={docsUrl} onChange={e=>setDocsUrl(e.target.value)} placeholder="https://example.com/help"/></label></>

  return <section id="community-diagnostic" className="community-diagnostic scroll-mt-24" aria-labelledby="diagnostic-title" aria-busy={pending}>
    <div className="diagnostic-heading"><div className="diagnostic-heading-icon"><MessageCircle size={22} aria-hidden="true"/></div><div><h2 id="diagnostic-title">{result?'Your community preview':'See what answerLoops could do for your community'}</h2><p>{result&&hasDraft&&view==='proof'?(result.elapsedMs!==undefined?`${selected?.review==='partial'?'Partial draft':'Draft'} checked in ${Math.max(1,Math.round(result.elapsedMs/1000))}s. Ready for your review.`:`A draft from ${selected?draftOrigin(selected):'your guides'}, ready for review.`):inviting?'Try a question your members ask.':result?'A real question and your next step.':'Try it on a real question. No sign-up needed.'}</p></div></div>
    {/* Shows visitors' own questions and links, so click analytics skips it. */}
    <div className="diagnostic-body ph-no-capture" ref={bodyRef}>
      {pending?<div className="diagnostic-progress" role="status" aria-live="polite">

        {!!community?.questions?.length&&<div className="diagnostic-live-evidence"><strong>{publicMode?'Recent questions from your community':'Your question'}</strong>{community.questions.slice(0,2).map(q=><div key={q.url??q.text}>{q.url?<a href={q.url} target="_blank" rel="noreferrer">{q.text} <ExternalLink size={12}/></a>:q.text}</div>)}</div>}
        <div className="diagnostic-progress-current"><LoaderCircle className="diagnostic-spinner" size={22}/><div><strong>{status}</strong><small>{guides?`${guides.guidesRead} published guides retrieved`:publicMode?'Only publicly accessible information':docsUrl?'Using your published guide':'Preparing a ticket preview'}</small></div></div>
      </div>:result?<div className="diagnostic-results" aria-live="polite">
        <div className="diagnostic-result-nav" role="group" aria-label="Explore your preview">
          <button type="button" aria-pressed={view==='proof'} onClick={()=>changeView('proof')}><MessageSquare size={16}/> Support opportunity</button>
          {publicMode&&!inviting&&result.sampled>0&&<button type="button" aria-pressed={view==='insights'} onClick={()=>changeView('insights')}><BarChart3 size={16}/> What we found</button>}
          {followupEnabled&&<button type="button" aria-pressed={view==='followup'} onClick={()=>changeView('followup')}><Mail size={16}/> Get help</button>}
        </div>
        {view==='insights'&&<div className="diagnostic-result-panel">
          <div className="diagnostic-panel-intro"><h3>Your community at a glance</h3><p>A snapshot of public conversations, not a full support audit.</p></div>
          <SampleInsights {...result}/>
          {result.sampleIncomplete&&<p className="diagnostic-partial">Some threads were unavailable. Counts reflect only the public evidence we could read.</p>}

        </div>}
        {view==='followup'&&<div className="diagnostic-result-panel">
          {leadStatus==='sent'?<div className="diagnostic-lead-success" role="status"><CheckCircle2 size={30}/><h3>Thanks! Your request is in.</h3><p>Nathan will be in touch about your community. You can still start your free trial whenever you’re ready.</p></div>:<form className="diagnostic-lead-form" onSubmit={submitLead}>
            <div className="diagnostic-panel-intro"><h3>Get a personalized community review.</h3><p>Nathan can help you connect answerLoops and identify opportunities in your community.</p></div>
            <label className="diagnostic-field">Your work email<input type="email" autoComplete="email" required maxLength={254} placeholder="you@company.com" value={email} onChange={e=>setEmail(e.target.value)} disabled={leadStatus==='sending'}/></label>
            <button type="submit" className="diagnostic-cta" disabled={leadStatus==='sending'}>{leadStatus==='sending'?'Sending…':'Request my community review'} <ArrowRight size={17}/></button>
            <small>Nathan, founder of answerLoops, will personally follow up. By submitting, you share your email, public links and preview summary (and any time estimate you entered). No newsletter signup. <a href="/privacy">Privacy policy</a>.</small>
            {leadError&&<p className="diagnostic-error" role="alert">{leadError}</p>}
          </form>}
        </div>}
        {view==='proof'&&<div className="diagnostic-result-panel">
        {selected?.question?<div className="diagnostic-question diagnostic-opportunity"><div className="diagnostic-ticket-top"><span><Ticket size={15}/> {communityWorkflow?'Ticket preview':'Question preview'} · {selectedPlatform?.label}</span><span className="diagnostic-ticket-status">{hasDraft?'Awaiting your review':'Needs team input'}</span></div><p>{selected.question}</p>{publicMode&&threadSummary(selected)&&<small className="diagnostic-thread-state">{threadSummary(selected)}</small>}<div className="diagnostic-copy-row">{publicMode&&selected.questionUrl&&<a href={selected.questionUrl} target="_blank" rel="noreferrer">View original question <ExternalLink size={13}/></a>}{communityWorkflow&&<button type="button" className="diagnostic-text-button" onClick={()=>copyPreview('ticket')}><Copy size={14}/> Copy ticket</button>}</div>{selected.originalContext&&<details className="diagnostic-original"><summary>Original post excerpt</summary><p>{selected.originalContext}</p></details>}</div>:<form id="diagnostic-form" className="diagnostic-form" onSubmit={submit}>
          <div className="diagnostic-panel-intro"><h3>See how we’d handle a real question</h3><p>{result.accessLimited||!result.sampled?'We couldn’t read this community publicly, but you can still try it.':`We read ${result.sampled} ${result.sampleLabel} and none was a clear support question. Try one your members ask.`}{example&&<> Or {exampleLink}.</>}</p></div>
          {questionFields}
        </form>}
        {inviting&&example}
        {hasDraft&&selected?<><div className="diagnostic-draft"><span>{(selected.review==='partial'?'Partial AI draft from ':'AI draft from ')+draftOrigin(selected)}</span>{selected.review==='checked'&&<span className="diagnostic-checked-label"><CheckCircle2 size={13}/> Evidence checked</span>}<p className="diagnostic-draft-note"><strong>Draft for your team to review.</strong>{draftNote(selected)}</p><div className="diagnostic-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img','a']} unwrapDisallowed>{selected.answer!}</ReactMarkdown></div>{(selected.sources?.length?selected.sources:[selected.source!]).map((source,i)=><div className="diagnostic-source" key={source.url+'-'+i}><a className="diagnostic-source-link" href={source.url} target="_blank" rel="noreferrer">{source.title} <ExternalLink size={13}/></a>{source.quote&&<details className="diagnostic-evidence"><summary><strong>Evidence the reviewer used</strong></summary>{(source.quotes??[source.quote]).map((quote,j)=><blockquote key={j}>{quote}</blockquote>)}</details>}<details><summary>View source excerpt</summary><div className="diagnostic-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img','a']} unwrapDisallowed>{source.excerpt}</ReactMarkdown></div></details></div>)}<button type="button" className="diagnostic-text-button diagnostic-copy-draft" onClick={()=>copyPreview('draft')}><Copy size={14}/> Copy draft</button></div>
          <div className={`diagnostic-review ${selected.review==='checked'?'diagnostic-review-checked':''}`}><CheckCircle2 size={20}/><div><strong>{selected.review==='checked'?'AI reviewer found support in the source':'Part of this answer is supported'}</strong>{selected.review==='partial'&&<p>{selected.unanswered}</p>}<p>{communityWorkflow?'Your team decides what gets posted.':'This preview demonstrates source-backed drafting, not live posting.'}</p></div></div>
          {communityWorkflow&&<div className="diagnostic-decision" id="diagnostic-decision">{decision==='approved'?<><strong>Approved in this preview</strong><p>Nothing was posted. Once connected, your team can send an approved reply to {platform} and track the ticket through resolution.</p></>:decision==='dismissed'?<><strong>Dismissed in this preview</strong><p>Nothing was posted. The question remains with your team.</p></>:decision==='editing'?<><label htmlFor="diagnostic-draft-edit">Edit the draft</label><textarea id="diagnostic-draft-edit" value={draftEdit} onChange={e=>setDraftEdit(e.target.value)} rows={4}/><small>Your edits are not checked by the AI reviewer.</small><div className="diagnostic-review-actions"><button type="button" disabled={!draftEdit.trim()} onClick={()=>setDecision('approved')}>Approve edited draft</button><button type="button" onClick={()=>setDecision('idle')}>Cancel</button></div></>:<><strong>Would you send this reply?</strong><div className="diagnostic-review-actions">{selected.review==='checked'&&<button type="button" onClick={()=>setDecision('approved')}>Approve</button>}<button type="button" onClick={()=>{setDraftEdit(selected.answer??'');setDecision('editing')}}>Edit</button><button type="button" onClick={()=>setDecision('dismissed')}>Dismiss</button></div></>}{(decision==='approved'||decision==='dismissed')&&<button type="button" className="diagnostic-text-button" onClick={()=>setDecision('idle')}>Review again</button>}</div>}
        </>:selected?.question?<div className="diagnostic-review"><CircleAlert size={20}/><div><strong>This question needs your team</strong><p>{communityWorkflow?'answerLoops keeps these questions with your team rather than guessing. ':''}{selected.review==='not-completed'?(result.review==='not-completed'?'Answer verification couldn’t finish. You can still use this ticket.':'No answer was verified for this question in this preview.'):selected.unanswered||(result.guideDiscoveryIncomplete?'Some published guides were unavailable. We couldn’t verify a draft.':result.guidesRead?'We couldn’t verify a suitable reply in the guides checked.':'We couldn’t retrieve supporting documentation in this preview.')}</p><button type="button" className="diagnostic-text-button" onClick={retryGuide}>Add a guide and try again <ArrowRight size={14}/></button></div></div>:null}
        {publicMode&&!hasDraft&&!inviting&&result.sampled>0&&(!!result.insights?.noReplyAfterDay||!!result.questionsFound)&&<button type="button" className="diagnostic-opportunity-summary" onClick={()=>changeView('insights')}><span><strong>{result.insights?.noReplyAfterDay?result.insights.noReplyAfterDay+' of '+(result.insights.noReplyEligible??result.insights.replySampleSize):result.questionsFound}</strong> {result.insights?.noReplyAfterDay?'sampled questions aged 24h+ with no public reply observed':'likely support questions found'}<small>{result.sampled} {result.sampleLabel} sampled · Not total support volume</small></span><ArrowRight size={16}/></button>}
        {copyStatus&&<p className="diagnostic-copy-status" role="status">{copyStatus}</p>}{copyFallback&&<textarea aria-label="Text to copy" readOnly value={copyFallback} rows={4} onFocus={e=>e.target.select()}/>}
        {publicMode&&!hasDraft&&!!result.observedQuestions?.length&&<details className="diagnostic-live-evidence"><summary>Other sampled questions</summary>{result.observedQuestions.slice(0,3).map(q=><div key={q.url}><a href={q.url} target="_blank" rel="noreferrer">{q.text} <ExternalLink size={12}/></a></div>)}</details>}
        {!hasDraft&&!inviting&&example}
        {communityWorkflow&&!inviting&&<div className="diagnostic-workflow"><Ticket size={16}/><span>Capture</span><ArrowRight size={12}/><span>Draft &amp; review</span><ArrowRight size={12}/><span>Reply &amp; resolve</span></div>}
        </div>}
      </div>:<form id="diagnostic-form" className="diagnostic-form" onSubmit={submit}>
        {!platform?<><h3 className="diagnostic-platform-heading">Where does your community ask questions?</h3><div className="diagnostic-platform-grid" role="group" aria-label="Community platform">{platformOptions.map(p=><button type="button" key={p.name} className={p.name==='Other'?'diagnostic-other-platform':undefined} onClick={()=>selectPlatform(p.name)}><span className="diagnostic-platform-icon" aria-hidden="true">{p.name==='Other'?<MessageCircle size={17}/>:<IntegrationIcon name={p.name} color={p.color}/>}</span>{p.label}</button>)}</div></>:<>
          <div className="diagnostic-platform-selected"><div><span className="diagnostic-platform-icon" aria-hidden="true">{selectedPlatform&&selectedPlatform.name!=='Other'?<IntegrationIcon name={selectedPlatform.name} color={selectedPlatform.color}/>:<MessageCircle size={17}/>}</span><strong>{selectedPlatform?.label}</strong>{platform!=='Other'&&<span className="diagnostic-fit"><Check size={13}/> {selectedPlatform?.beta?'Supported · beta':'Supported'}</span>}</div><button className="diagnostic-text-button" type="button" onClick={()=>selectPlatform('')}>Change</button></div>
          {platform==='Other'?<div className="diagnostic-fit-note"><strong>Check your fit first.</strong> Native replies require a supported integration. You can still try drafting an answer from a real question. <a href="/docs/integrations">View supported integrations</a>.</div>:platform==='AI Chat'?<p className="diagnostic-fit-note">Website chat can help visitors using your published guides. Try an example question below.</p>:!publicMode?<p className="diagnostic-fit-note">{publicPlatform?'Try a question without accessing your community.':`${platform} conversations require a connected workspace. We can’t read them from a link alone.`} Try a real question instead.</p>:null}
          {publicMode?<><label className="diagnostic-field">{platform==='GitHub'?'Repository or discussion link':'Public Discourse forum link'}<input required maxLength={1000} value={communityUrl} onChange={e=>setCommunityUrl(e.target.value)} placeholder={platform==='GitHub'?'https://github.com/your-org/your-repo':'https://community.example.com'}/></label><details className="diagnostic-optional-guide" open={showGuide||Boolean(docsUrl)} onToggle={event=>setShowGuide(event.currentTarget.open)}><summary>Add a published guide (optional)</summary><label className="diagnostic-field"><span className="sr-only">Published guide link</span><input aria-label="Published guide link" maxLength={1000} value={docsUrl} onChange={e=>setDocsUrl(e.target.value)} placeholder="https://example.com/help"/></label></details><button type="button" className="diagnostic-text-button" onClick={()=>setManual(true)}>Private community? Try a pasted question</button></>:<>{questionFields}{publicPlatform&&<button type="button" className="diagnostic-text-button" onClick={()=>setManual(false)}>Use public community link instead</button>}</>}
        </>}
        {error&&<p className="diagnostic-error" role="alert">{error}</p>}
        {example}
      </form>}
    </div>
    <div className="diagnostic-footer">
      {pending?<><button className="diagnostic-cta" disabled><LoaderCircle className="diagnostic-spinner" size={17}/> Checking your sources…</button><small><ShieldCheck size={15}/> Nothing is posted to your community.</small></>:result?<>
        {view==='insights'&&<button type="button" className="diagnostic-cta" onClick={()=>changeView('proof')}>See how we handle a question <ArrowRight size={17}/></button>}
        {view==='proof'&&inviting&&<button type="submit" form="diagnostic-form" className="diagnostic-cta">Preview my question <ArrowRight size={17}/></button>}

        {startHref&&platform!=='Other'?<a href={startHref} className={view!=='proof'||inviting?'diagnostic-followup-link':'diagnostic-cta'}>{trialLabel} <ArrowRight size={17}/></a>:platform==='Other'?<a className="diagnostic-cta" href="/docs/integrations">See supported integrations <ArrowRight size={17}/></a>:null}
        {startHref&&platform!=='Other'&&view==='proof'&&!inviting&&<small className="diagnostic-trial-note">14 days free · No card required</small>}<div className="diagnostic-result-links"><button type="button" className="diagnostic-text-button" disabled={leadStatus==='sending'} onClick={()=>selectPlatform('')}><ArrowLeft size={14}/> Try another platform</button><a href="#time-savings" className="diagnostic-text-button" onClick={savings}>Estimate time savings <ArrowRight size={14}/></a></div>
      </>:<>{platform?<button className="diagnostic-cta" type="submit" form="diagnostic-form">{publicMode?'Analyze my community':'Preview my question'} <ArrowRight size={17}/></button>:<div className="diagnostic-entry-hint"><Link2 size={16}/><span>Select a platform, or {exampleLink}</span></div>}<small><ShieldCheck size={15}/> Only public information or the question you provide is read. Nothing is posted.</small></>}
    </div>
  </section>
}
