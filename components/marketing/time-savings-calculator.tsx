'use client'

import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Clock, RotateCcw } from 'lucide-react'

const INPUTS = [
  { key: 'questions', label: 'Team questions per month', unit: 'questions', min: 0, max: 1000000, step: 1, initial: '500' },
  { key: 'coverage', label: 'Covered by your guides', unit: '%', min: 0, max: 100, step: 1, initial: '60' },
  { key: 'manual', label: 'Research & prepare an answer', unit: 'min', min: 0, max: 480, step: 0.1, initial: '8' },
  { key: 'review', label: 'Review & correct a draft', unit: 'min', min: 0, max: 480, step: 0.1, initial: '2' },
] as const

type InputKey = (typeof INPUTS)[number]['key']
const initial = Object.fromEntries(INPUTS.map(({ key, initial }) => [key, initial])) as Record<InputKey, string>
const formatHours = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 })
const formatDollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const WORKING_HOURS_PER_YEAR = 40 * 52
type CostBasis = 'salary' | 'hourly'
type CalculatorTab = 'time' | 'cost'
const TABS = [{ id: 'time', label: 'Time savings' }, { id: 'cost', label: 'Cost of support' }] as const

export function TimeSavingsCalculator() {
  const [activeTab, setActiveTab] = useState<CalculatorTab>('time')
  const tabRefs = useRef<Partial<Record<CalculatorTab, HTMLButtonElement | null>>>({})
  const [inputs, setInputs] = useState(initial)
  const [costBasis, setCostBasis] = useState<CostBasis>('salary')
  const [cost, setCost] = useState('')
  const [diagnosticContext,setDiagnosticContext]=useState<{checked:number;analyzed:number}|null>(null)
  const adjusted=useRef(false)
  useEffect(()=>{
    const receive=(event:Event)=>{
      const detail=(event as CustomEvent<{checked:number;analyzed:number}>).detail
      if(!detail||!Number.isInteger(detail.checked)||!Number.isInteger(detail.analyzed)||detail.checked<0||detail.analyzed<detail.checked)return
      setDiagnosticContext(detail)
      setActiveTab('time')
      // A targeted mini sample is not representative of monthly demand.
      // Only clear untouched illustrative volume and coverage assumptions.
      if(!adjusted.current)setInputs(previous=>({...previous,questions:'',coverage:''}))
    }
    window.addEventListener('answerloops:diagnostic-savings',receive)
    return ()=>window.removeEventListener('answerloops:diagnostic-savings',receive)
  },[])
  const valid = INPUTS.every(({ key, min, max, step }) => {
    const value = Number(inputs[key])
    return inputs[key].trim() !== '' && Number.isFinite(value) && value >= min && value <= max && (step !== 1 || Number.isInteger(value))
  })
  const coveredQuestions = valid ? Number(inputs.questions) * (Number(inputs.coverage) / 100) : null
  const currentHours = coveredQuestions === null ? null : coveredQuestions * Number(inputs.manual) / 60
  const draftHours = coveredQuestions === null ? null : coveredQuestions * Number(inputs.review) / 60
  const monthly = currentHours === null || draftHours === null ? null : currentHours - draftHours
  const comparisonMax = Math.max(currentHours ?? 0, draftHours ?? 0)
  const extra = monthly !== null && monthly < 0
  const monthlyLabel = monthly === null ? '—' : formatHours.format(Math.abs(monthly))
  const annualLabel = monthly === null ? '—' : formatHours.format(Math.abs(monthly * 12))
  const hasCost = cost.trim() !== ''
  const costAmount = Number(cost)
  const hourlyCost = costBasis === 'salary' ? costAmount / WORKING_HOURS_PER_YEAR : costAmount
  const monthlyValue = monthly === null ? null : Math.abs(monthly) * hourlyCost
  const invalidCost = hasCost && (!Number.isFinite(costAmount) || costAmount < 0 || (comparisonMax > 0 && !Number.isFinite(comparisonMax * hourlyCost * 12)))
  const showValue = hasCost && !invalidCost && monthlyValue !== null

  useEffect(()=>{
    window.dispatchEvent(new CustomEvent('answerloops:diagnostic-estimate',{detail:adjusted.current&&valid?{questions:Number(inputs.questions),coverage:Number(inputs.coverage),manual:Number(inputs.manual),review:Number(inputs.review)}:undefined}))
  },[inputs,valid])

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 'time' : event.key === 'End' ? 'cost' : activeTab === 'time' ? 'cost' : 'time'
    setActiveTab(next)
    tabRefs.current[next]?.focus()
  }

  function reset() {
    setInputs(initial)
    setDiagnosticContext(null)
    adjusted.current=false
    setCostBasis('salary')
    setCost('')
  }

  return (
    <section id="time-savings" className="savings-calculator scroll-mt-28" aria-labelledby="savings-title">
      <div className="savings-heading">
        <Clock size={20} aria-hidden="true" />
        <h2 id="savings-title">How much time could your team get back?</h2>
      </div>
      {diagnosticContext&&<div className="savings-diagnostic-context"><strong>{diagnosticContext.checked} of {diagnosticContext.analyzed} analyzed questions had fully source-checked drafts.</strong><p>That targeted sample is not a coverage rate. Enter your own monthly question volume and estimated guide coverage to project team time savings.</p></div>}
      <div className="savings-tabs" role="tablist" aria-label="Calculator view">
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`savings-tab-${id}`}
            aria-controls={`savings-panel-${id}`}
            aria-selected={activeTab === id}
            tabIndex={activeTab === id ? 0 : -1}
            ref={(element) => { tabRefs.current[id] = element }}
            onClick={() => setActiveTab(id)}
            onKeyDown={navigateTabs}
          >{label}</button>
        ))}
      </div>
      <div role="tabpanel" id="savings-panel-time" aria-labelledby="savings-tab-time" hidden={activeTab !== 'time'}>
      {activeTab === 'time' && (
        <>
          <div className="savings-inputs">
            {INPUTS.map(({ key, label, unit, min, max, step }) => {
              const value = Number(inputs[key])
              const invalid = inputs[key].trim() === '' || !Number.isFinite(value) || value < min || value > max || (step === 1 && !Number.isInteger(value))
              return (
                <label key={key} className="savings-field">
                  <span>{label}</span>
                  <span className="savings-input-wrap">
                    <input type="number" aria-label={unit === '%' ? `${label} (percent)` : unit === 'min' ? `${label} (minutes)` : label} aria-describedby={[unit === 'min' ? 'savings-team-note' : '', invalid ? `savings-${key}-error` : ''].filter(Boolean).join(' ') || undefined} inputMode={step === 1 ? 'numeric' : 'decimal'} min={min} max={max} step={step} value={inputs[key]} aria-invalid={invalid || undefined} onChange={(event) => {adjusted.current=true;setInputs((previous) => ({ ...previous, [key]: event.target.value }))}} />
                    {unit !== 'questions' && <span aria-hidden="true">{unit}</span>}
                  </span>
                  {invalid && <small id={`savings-${key}-error`}>Enter {step === 1 ? 'a whole number' : 'a number'} from {min} to {max.toLocaleString('en-US')}.</small>}
                </label>
              )
            })}
          </div>
          <p className="savings-team-note" id="savings-team-note">Combined minutes per question, across everyone involved.</p>
          {currentHours !== null && draftHours !== null && (
            <div className="savings-comparison" role="region" aria-label="Estimated time spent before and with answerLoops" aria-live="polite" aria-atomic="true">
              <p className="savings-comparison-heading">Time spent on questions your guides cover</p>
              {[
                { label: 'Current workflow', hours: currentHours, style: 'current' },
                { label: 'With answerLoops', hours: draftHours, style: 'draft' },
              ].map(({ label, hours, style }) => (
                <div className="savings-comparison-row" key={style}>
                  <div className="savings-comparison-label">
                    <span>{label}</span>
                    <strong>{formatHours.format(hours)} hrs/mo <span>· {formatHours.format(hours * 12)} hrs/yr</span></strong>
                  </div>
                  <div className="savings-comparison-track" aria-hidden="true">
                    <div className={`savings-comparison-fill savings-comparison-fill-${style}`} style={{ width: `${comparisonMax === 0 ? 0 : hours / comparisonMax * 100}%` }} />
                  </div>
                </div>
              ))}
              <p className="savings-comparison-note">Questions not covered by your guides are excluded.</p>
            </div>
          )}
          <div className="savings-results" aria-live="polite" aria-atomic="true">
            <p>{extra ? 'Estimated additional time' : 'Potential team time savings'}</p>
            <div className="savings-totals">
              <div><strong>{monthlyLabel}<span> hrs</span></strong><span>per month</span></div>
              <div><strong>{annualLabel}<span> hrs</span></strong><span>per year</span></div>
            </div>
            {extra && <p className="savings-result-note">Reviewing drafts takes longer than preparing answers with these assumptions.</p>}
            {!valid && <p className="savings-result-note">Enter valid values to calculate your estimate.</p>}
          </div>
        </>
      )}
      </div>
      <div role="tabpanel" id="savings-panel-cost" aria-labelledby="savings-tab-cost" hidden={activeTab !== 'cost'}>
      {activeTab === 'cost' && (
        <>
          <p className="savings-cost-context">{valid ? `${formatHours.format(Number(inputs.questions))} questions/mo · ${inputs.coverage}% covered · ${inputs.manual} to ${inputs.review} team minutes per answer` : 'Enter valid assumptions in the Time savings tab to calculate your costs.'}</p>
          <fieldset className="savings-cost">
            <legend>Value your team’s time <span>(optional)</span></legend>
            <div className="savings-cost-fields">
              <select
                aria-label="Team cost basis"
                value={costBasis}
                onChange={(event) => {
                  setCostBasis(event.target.value as CostBasis)
                  setCost('')
                }}
              >
                <option value="salary">Average annual salary</option>
                <option value="hourly">Average hourly cost</option>
              </select>
              <label className="savings-input-wrap">
                <span aria-hidden="true">$</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  aria-label={costBasis === 'salary' ? 'Average annual salary (USD)' : 'Average hourly cost (USD)'}
                  aria-describedby={invalidCost ? 'savings-cost-error' : 'savings-cost-help'}
                  aria-invalid={invalidCost || undefined}
                  placeholder="Enter amount"
                  value={cost}
                  onChange={(event) => setCost(event.target.value)}
                />
                <span aria-hidden="true">{costBasis === 'salary' ? '/yr' : '/hr'}</span>
              </label>
            </div>
            <p id="savings-cost-help">Enter the average per person for the people doing this work (USD).</p>
            {invalidCost && <p id="savings-cost-error">Enter a valid, non-negative amount.</p>}
          </fieldset>

          {currentHours !== null && draftHours !== null && (
            <div className="savings-comparison" role="region" aria-label="Estimated labor value before and with answerLoops" aria-live="polite" aria-atomic="true">
              <p className="savings-comparison-heading">Labor value for questions your guides cover</p>
              {[
                { label: 'Current workflow', hours: currentHours, style: 'current' },
                { label: 'With answerLoops', hours: draftHours, style: 'draft' },
              ].map(({ label, hours, style }) => (
                <div className="savings-comparison-row" key={style}>
                  <div className="savings-comparison-label">
                    <span>{label}</span>
                    <strong>{showValue ? `${formatDollars.format(hours * hourlyCost)}/mo` : '—'} {showValue && <span>· {formatDollars.format(hours * hourlyCost * 12)}/yr</span>}</strong>
                  </div>
                  <div className="savings-comparison-track" aria-hidden="true">
                    <div className={`savings-comparison-fill savings-comparison-fill-${style}`} style={{ width: `${!showValue || hourlyCost === 0 || comparisonMax === 0 ? 0 : hours / comparisonMax * 100}%` }} />
                  </div>
                </div>
              ))}
              <p className="savings-comparison-note">Questions not covered by your guides are excluded.</p>
            </div>
          )}
          {showValue && (
            <div className="savings-value" aria-live="polite" aria-atomic="true">
              <p>{extra ? 'Value of additional time required' : 'Value of reclaimed time'}</p>
              <div className="savings-totals">
                <div><strong>{formatDollars.format(monthlyValue)}</strong><span>per month</span></div>
                <div><strong>{formatDollars.format(monthlyValue * 12)}</strong><span>per year</span></div>
              </div>
              <p className="savings-value-note">Estimated time value, not a reduction in payroll.</p>
            </div>
          )}
          {!showValue && <p className="savings-cost-empty">{valid ? 'Enter your own team cost to estimate the value of reclaimed time.' : 'Update your time assumptions to calculate the value of reclaimed time.'}</p>}
        </>
      )}
      </div>
      <div className="savings-foot">
        <p>Illustrative estimate based on your inputs, not measured customer results.</p>
        <button type="button" onClick={reset}><RotateCcw size={14} aria-hidden="true" /> Reset</button>
      </div>
      <details className="savings-formula">
        <summary>How we calculate this</summary>
        <p>The comparison includes only questions covered by your guides. Current hours = covered questions × combined preparation minutes ÷ 60. With answerLoops = covered questions × combined draft review minutes ÷ 60. Subtract the second estimate from the first to calculate potential time savings. Count each question once, but add the time spent by everyone on it. If two people spend 5 minutes each, enter 10 minutes. Annual estimates multiply the monthly result by 12.</p>
        <p>Time value = estimated team hours × average hourly cost per person. Average annual salary is divided by 2,080 hours (40 hours/week × 52 weeks), excluding benefits and overhead. Use a time-weighted average if different roles spend different amounts of time on questions. You can include benefits and overhead in the hourly cost instead.</p>
      </details>
    </section>
  )
}
