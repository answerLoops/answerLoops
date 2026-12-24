'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, ArrowLeft, BookOpen, CheckCircle2, ExternalLink, LoaderCircle, MessageCircle, ShieldCheck, Ticket, Check, Link2 } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { MARKETED_CHANNELS } from '@/lib/marketing/channels'
import { IntegrationIcon } from './integration-icon'
import type { DiagnosticAnswer, DiagnosticInput, DiagnosticProgress, DiagnosticResult } from '@/lib/marketing/diagnostic/types'
import type { DiagnosticLead } from '@/lib/marketing/diagnostic/types'
import { createDiagnosticAgent, type DiagnosticAgentState } from './diagnostic-agent'

const channels = MARKETED_CHANNELS.map(channel => ({...channel, label: channel.name==='AI Chat'?'Website chat':channel.name, beta:['Circle','Google Chat','Email'].includes(channel.name)}))
const platformOptions = [...channels, {name:'Other',label:'Other',color:'#64748b',href:'/docs/integrations',beta:false}]
const formatReply=(minutes:number)=>minutes<1?'Under 1 min':minutes<60?`${Math.round(minutes)} min`:minutes<1440?`${(minutes/60).toFixed(1)} hrs`:`${(minutes/1440).toFixed(1)} days`
const formatAge=(hours:number)=>hours>=8760?`${(hours/8760).toFixed(1)} years`:hours>=48?`${Math.floor(hours/24)} days`:`${hours} hours`

const sourcesOf=(a:DiagnosticAnswer)=>a.sources?.length?a.sources:a.source?[a.source]:[]
/** A draft has to use a published guide. One resting only on a reply in the
 * thread repeats what somebody already wrote, so it is not shown as ours. */
const isSupportedDraft=(a:DiagnosticAnswer)=>Boolean(a.answer&&['checked','partial'].includes(a.review)&&sourcesOf(a).some(s=>s.kind!=='community-reply'))

/** Forum titles carry status tags and form labels that are not the question. */
export const questionTitle=(title:string)=>title.replace(/^\s*(?:title|question|subject)\s*:\s*/i,'').replace(/^\s*[[(](?:re)?solved[\])]\s*|\s*[[(](?:re)?solved[\])]\s*$/gi,'').trim()||title

type TicketView={kind:'draft'|'guide'|'open';ticket:DiagnosticAnswer;answered?:boolean}
/** The strongest thing we can show and stand behind: a draft from the guides,
 * then a guide a trusted reply linked, then the question on its own. */
function pickTicket(result:DiagnosticResult|null):TicketView|null {
  if(!result)return null
  const answers=[...(result.answers??[]),result]
  const draft=answers.find(a=>a.review==='checked'&&isSupportedDraft(a))??answers.find(isSupportedDraft)
  if(draft)return {kind:'draft',ticket:draft}
  const plain=(q:Partial<DiagnosticAnswer>):DiagnosticAnswer=>({question:null,questionUrl:null,...q,answer:null,source:null,sources:undefined,review:'needs-human'})
  const {linkedGuide}=result
  if(linkedGuide)return {kind:'guide',ticket:plain({...linkedGuide,acceptedAnswer:linkedGuide.accepted}),answered:linkedGuide.accepted}
  const asked=answers.find(a=>a.question)
  // A checked answer resting only on a reply means the thread answers it.
  if(asked)return {kind:'open',ticket:plain(asked),answered:Boolean(asked.acceptedAnswer||asked.answer&&asked.review==='checked'&&sourcesOf(asked).length)}
  const seen=result.observedQuestions?.find(q=>q.publicReplies===0)??result.observedQuestions?.[0]
  return seen?{kind:'open',ticket:plain({question:seen.text,questionUrl:seen.url,publicReplies:seen.publicReplies,ageHours:seen.ageHours,firstReplyMinutes:seen.firstReplyMinutes,acceptedAnswer:seen.acceptedAnswer}),answered:seen.acceptedAnswer}:null
}

function threadSummary(a:DiagnosticAnswer) {
  return [a.ageHours===undefined?null:'Asked '+formatAge(a.ageHours)+' ago',a.publicReplies===undefined?null:a.publicReplies===0?'No public reply':a.publicReplies+' public '+(a.publicReplies===1?'reply':'replies'),a.acceptedAnswer?'Answer accepted':null].filter(Boolean).join(' · ')
}

/** One observation, and only when the sample supports it. */
function communityFact({linkedGuide,insights}:DiagnosticResult):string|null {
  if(linkedGuide&&linkedGuide.threads>1)return `In ${linkedGuide.threads} of the threads we read, a trusted reply pointed to a published guide.`
  if(insights?.noReplyAfterDay&&insights.noReplyEligible)return `${insights.noReplyAfterDay} of ${insights.noReplyEligible} questions we read had no public reply after a day.`
  if(insights?.medianFirstReplyMinutes!==undefined&&insights.medianFirstReplyMinutes>=60&&(insights.firstReplySampleSize??0)>=5)return `First replies took about ${formatReply(insights.medianFirstReplyMinutes)}, across ${insights.firstReplySampleSize} questions we read.`
  return null
}

const STEPS=['New','Drafted','Approved','Resolved']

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
  const [view,setView]=useState<'ticket'|'followup'>('ticket')
  const [email,setEmail]=useState('')
  const [leadStatus,setLeadStatus]=useState<'idle'|'sending'|'sent'|'error'>('idle')
  const [leadError,setLeadError]=useState('')
  const estimate=useRef<DiagnosticLead['estimate']>(undefined)
  useEffect(()=>{
    const receive=(event:Event)=>{estimate.current=(event as CustomEvent<DiagnosticLead['estimate']>).detail}
    window.addEventListener('answerloops:diagnostic-estimate',receive)
    return ()=>window.removeEventListener('answerloops:diagnostic-estimate',receive)
  },[])
  function changeView(next:typeof view){setView(next);bodyRef.current?.scrollTo?.({top:0})}
  async function submitLead(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!result||leadStatus==='sending'||leadStatus==='sent')return
    setLeadStatus('sending');setLeadError('')
    const clean=(value?:string|null)=>{if(!value)return undefined;try{const url=new URL(value);url.search='';url.hash='';return url.href}catch{return undefined}}
    const request:DiagnosticLead={email:email.trim(),consent:true,platform,communityUrl:publicMode?clean(communityUrl):undefined,docsUrl:clean(docsUrl||selected?.source?.url||(kind==='guide'?result.linkedGuide?.guide.url:undefined)),questionUrl:publicMode?clean(selected?.questionUrl):undefined,review:selected?.review??result.review,sampled:result.sampled,questionsFound:result.questionsFound,insights:publicMode&&result.insights?{noReplyAfterDay:result.insights.noReplyAfterDay,noReplyEligible:result.insights.noReplyEligible,firstReplySampleSize:result.insights.firstReplySampleSize,medianFirstReplyMinutes:result.insights.medianFirstReplyMinutes}:undefined,estimate:estimate.current}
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
  const shown=pickTicket(result)
  const selected=shown?.ticket
  const kind=shown?.kind
  // Nothing to show from the community: invite a question instead.
  const inviting=Boolean(result&&!shown)
  // The example describes replies in a connected channel, which these do not have.
  const example=communityWorkflow?<ExampleAnswer/>:null
  const exampleLink=<button type="button" className="diagnostic-example-link" onClick={()=>bodyRef.current?.scrollTo?.({top:bodyRef.current.scrollHeight,behavior:'smooth'})}>see an example answer</button>
  const community=progress.find(p=>p.stage==='community')
  const guides=progress.find(p=>p.stage==='guides')
  const drafting=progress.find(p=>p.stage==='drafting')
  const reviewing=progress.find(p=>p.stage==='reviewing')
  const status=reviewing?'Checking the draft against its sources…':drafting?'Preparing an answer from your guides…':community?'Looking for supporting documentation…':publicMode?'Reading your public community…':'Preparing your question…'

  function resetResult(){setResult(null);setProgress([]);setError('');setDecision('idle');setDraftEdit('');setView('ticket');setEmail('');setLeadStatus('idle');setLeadError('');bodyRef.current?.scrollTo?.({top:0})}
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
      setResult(state.result);setView('ticket')
    }catch(err){if(activeRun.current===agent)setError(err instanceof Error?err.message:'The preview is temporarily unavailable. Please try again.')}
    finally{if(activeRun.current===agent){activeRun.current=null;setPending(false);bodyRef.current?.scrollTo?.({top:0})}}
  }
  const trialLabel=platform==='AI Chat'?'Try website chat':`Connect ${platform} in your free trial`
  const savings=()=>window.dispatchEvent(new CustomEvent('answerloops:diagnostic-savings',{detail:{checked:selected?.review==='checked'?1:0,analyzed:selected?1:0}}))

  const fact=publicMode&&result?communityFact(result):null
  // Somebody already did the work here, so the ticket is not a new one.
  const answered=Boolean(shown?.answered)
  const step=decision==='approved'?2:kind==='draft'?1:answered?3:0
  const summary=kind==='draft'?'Drafted for your team to review. Nothing gets posted without you.':kind==='guide'?'A real question, and the guide that a reply pointed to.':answered?'A real question your community already answered.':'A real question, ready for your team to track.'

  const questionFields=<><label className="diagnostic-field">A real question your members ask<textarea required minLength={12} maxLength={1000} rows={2} value={question} onChange={e=>setQuestion(e.target.value)} placeholder="Where can I find the workshop recordings?"/><small>Leave out private or personal information.</small></label><label className="diagnostic-field">Add a public guide to try a draft (optional)<input aria-label="Published guide link" maxLength={1000} value={docsUrl} onChange={e=>setDocsUrl(e.target.value)} placeholder="https://example.com/help"/></label></>

  return <section id="community-diagnostic" className="community-diagnostic scroll-mt-24" aria-labelledby="diagnostic-title" aria-busy={pending}>
    <div className="diagnostic-heading"><div className="diagnostic-heading-icon"><MessageCircle size={22} aria-hidden="true"/></div><div><h2 id="diagnostic-title">{result?'Your community preview':'See what answerLoops could do for your community'}</h2><p>{!result?'Try it on a real question. No sign-up needed.':inviting?'Try a question your members ask.':view==='followup'?'Get a hand from the founder.':summary}</p></div></div>
    {/* Shows visitors' own questions and links, so click analytics skips it. */}
    <div className="diagnostic-body ph-no-capture" ref={bodyRef}>
      {pending?<div className="diagnostic-progress" role="status" aria-live="polite">

        {!!community?.questions?.length&&<div className="diagnostic-live-evidence"><strong>{publicMode?'Recent questions from your community':'Your question'}</strong>{community.questions.slice(0,2).map(q=><div key={q.url??q.text}>{q.url?<a href={q.url} target="_blank" rel="noreferrer">{questionTitle(q.text)} <ExternalLink size={12}/></a>:q.text}</div>)}</div>}
        <div className="diagnostic-progress-current"><LoaderCircle className="diagnostic-spinner" size={22}/><div><strong>{status}</strong><small>{guides?`${guides.guidesRead} published guides retrieved`:publicMode?'Only publicly accessible information':docsUrl?'Using your published guide':'Preparing a ticket preview'}</small></div></div>
      </div>:result?<div className="diagnostic-results" aria-live="polite">
        {view==='followup'&&<div className="diagnostic-result-panel">
          {leadStatus==='sent'?<div className="diagnostic-lead-success" role="status"><CheckCircle2 size={30}/><h3>Thanks! Your request is in.</h3><p>Nathan will be in touch about your community. You can still start your free trial whenever you’re ready.</p></div>:<form className="diagnostic-lead-form" onSubmit={submitLead}>
            <div className="diagnostic-panel-intro"><h3>Get a personalized community review.</h3><p>Nathan can help you connect answerLoops and identify opportunities in your community.</p></div>
            <label className="diagnostic-field">Your work email<input type="email" autoComplete="email" required maxLength={254} placeholder="you@company.com" value={email} onChange={e=>setEmail(e.target.value)} disabled={leadStatus==='sending'}/></label>
            <button type="submit" className="diagnostic-cta" disabled={leadStatus==='sending'}>{leadStatus==='sending'?'Sending…':'Request my community review'} <ArrowRight size={17}/></button>
            <small>Nathan, founder of answerLoops, will personally follow up. By submitting, you share your email, public links and preview summary (and any time estimate you entered). No newsletter signup. <a href="/privacy">Privacy policy</a>.</small>
            {leadError&&<p className="diagnostic-error" role="alert">{leadError}</p>}
          </form>}
        </div>}
        {view==='ticket'&&inviting&&<form id="diagnostic-form" className="diagnostic-form" onSubmit={submit}>
          <div className="diagnostic-panel-intro"><h3>See how we’d handle a real question</h3><p>{result.accessLimited||!result.sampled?'We couldn’t read this community publicly, but you can still try it.':`We read ${result.sampled} ${result.sampleLabel} but couldn’t pick out a question to show you. Try one your members ask.`}{example&&<> Or {exampleLink}.</>}</p></div>
          {questionFields}
          {example}
        </form>}
        {view==='ticket'&&selected&&<>
          <article className="diagnostic-ticket" aria-label="Ticket preview">
            <div className="diagnostic-ticket-top"><span><Ticket size={15} aria-hidden="true"/> {communityWorkflow?'Ticket':'Question'} · {selectedPlatform?.label}</span>{communityWorkflow&&<ol className="diagnostic-steps" aria-label="Ticket progress">{STEPS.map((name,i)=><li key={name} className={i===step||i<step&&(!answered||i===0)?'reached':undefined} aria-current={i===step?'step':undefined}>{name}</li>)}</ol>}</div>
            <h3>{publicMode&&selected.questionUrl?<a href={selected.questionUrl} target="_blank" rel="noreferrer">{questionTitle(selected.question??'')} <ExternalLink size={13} aria-hidden="true"/></a>:selected.question}</h3>
            {publicMode&&threadSummary(selected)&&<small className="diagnostic-thread-state">{threadSummary(selected)}</small>}
            {kind==='draft'&&<>
              {decision==='editing'?<div className="diagnostic-decision"><label htmlFor="diagnostic-draft-edit">Edit the draft</label><textarea id="diagnostic-draft-edit" value={draftEdit} onChange={e=>setDraftEdit(e.target.value)} rows={4}/></div>
              :<div className="diagnostic-draft"><span>{selected.review==='partial'?'Partial draft':'Draft'} from {sourcesOf(selected).some(s=>s.kind==='community-reply')?'your guides and an earlier reply':'your guides'}</span><div className="diagnostic-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img','a']} unwrapDisallowed>{decision==='approved'&&draftEdit?draftEdit:selected.answer!}</ReactMarkdown></div></div>}
              {selected.review==='partial'&&<p className="diagnostic-partial">{selected.unanswered||'Your team needs to complete this one.'}</p>}
              {communityWorkflow&&<div className="diagnostic-review-actions">{decision==='idle'?<>{selected.review==='checked'&&<button type="button" onClick={()=>setDecision('approved')}>Approve</button>}<button type="button" onClick={()=>{setDraftEdit(selected.answer??'');setDecision('editing')}}>Edit</button><button type="button" onClick={()=>setDecision('dismissed')}>Dismiss</button></>
              :decision==='editing'?<><button type="button" disabled={!draftEdit.trim()} onClick={()=>setDecision('approved')}>Approve edited draft</button><button type="button" onClick={()=>{setDraftEdit('');setDecision('idle')}}>Cancel</button></>
              :<p role="status"><strong>{decision==='approved'?'Approved in this preview.':'Dismissed in this preview.'}</strong> Nothing was posted. {decision==='approved'?`Once connected, the reply goes to ${platform} and the ticket stays with your team until it’s resolved.`:'The ticket stays with your team.'} <button type="button" className="diagnostic-text-button" onClick={()=>{setDraftEdit('');setDecision('idle')}}>Undo</button></p>}</div>}
              {sourcesOf(selected).map(source=><details className="diagnostic-evidence" key={source.url}><summary>Source: {source.title}</summary>{(source.quotes??[source.quote??source.excerpt]).map((quote,j)=><blockquote key={j}>{quote}</blockquote>)}<a className="diagnostic-source-link" href={source.url} target="_blank" rel="noreferrer">Open the {source.kind==='community-reply'?'reply':'guide'} <ExternalLink size={13}/></a></details>)}
            </>}
            {kind==='guide'&&result.linkedGuide&&<div className="diagnostic-draft"><span>{result.linkedGuide.accepted?'The accepted reply':'A team reply'} linked this guide</span>
              <a className="diagnostic-guide" href={result.linkedGuide.guide.url} target="_blank" rel="noreferrer"><BookOpen size={17} aria-hidden="true"/><span>{result.linkedGuide.guide.title}</span><ExternalLink size={13} aria-hidden="true"/></a>
              <p>Next time someone asks, answerLoops can start the draft from this guide. Your team approves it before it posts.</p></div>}
            {kind==='open'&&<div className="diagnostic-draft diagnostic-open"><span>{answered?'Already answered in the thread':'No draft for this one'}</span><p>{answered?`The answer is a reply someone wrote. ${result.guidesRead&&!result.guideDiscoveryIncomplete?'We didn’t find a published guide that covers it, so the next person may have to ask again.':'We couldn’t read enough of your published guides to draft from one.'} `:<>We don’t have an answer we’d stand behind, and we won’t guess. {communityWorkflow&&'answerLoops keeps it as a ticket until your team resolves it. '}</>}<button type="button" className="diagnostic-text-button" onClick={retryGuide}>Add a guide and try again <ArrowRight size={14}/></button></p></div>}
          </article>
          {fact&&<p className="diagnostic-fact">{fact}</p>}
          {kind==='open'&&example}
        </>}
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
        {view==='ticket'&&inviting&&<button type="submit" form="diagnostic-form" className="diagnostic-cta">Preview my question <ArrowRight size={17}/></button>}

        {startHref&&platform!=='Other'?<a href={startHref} className={view!=='ticket'||inviting?'diagnostic-followup-link':'diagnostic-cta'}>{trialLabel} <ArrowRight size={17}/></a>:platform==='Other'?<a className="diagnostic-cta" href="/docs/integrations">See supported integrations <ArrowRight size={17}/></a>:null}
        {startHref&&platform!=='Other'&&view==='ticket'&&!inviting&&<small className="diagnostic-trial-note">14 days free · No card required</small>}
        <div className="diagnostic-result-links">{view==='followup'?<button type="button" className="diagnostic-text-button" onClick={()=>changeView('ticket')}><ArrowLeft size={14}/> Back to my preview</button>:<button type="button" className="diagnostic-text-button" onClick={()=>selectPlatform('')}><ArrowLeft size={14}/> Start over</button>}{followupEnabled&&view==='ticket'&&<button type="button" className="diagnostic-text-button" onClick={()=>changeView('followup')}>Get help</button>}<a href="#time-savings" className="diagnostic-text-button" onClick={savings}>Estimate time savings</a></div>
      </>:<>{platform?<button className="diagnostic-cta" type="submit" form="diagnostic-form">{publicMode?'Analyze my community':'Preview my question'} <ArrowRight size={17}/></button>:<div className="diagnostic-entry-hint"><Link2 size={16}/><span>Select a platform, or {exampleLink}</span></div>}<small><ShieldCheck size={15}/> Only public information or the question you provide is read. Nothing is posted.</small></>}
    </div>
  </section>
}
