// Port of ui/screens/NursingScorecardCard.kt (FEEDBACK.md §2.9): renders the scorecard JSON that
// analysis/NursingScorecard computed; nothing is scored here.
import { useState } from 'react'
import { HorizontalDivider, LinearProgressIndicator, TextButton } from '@/ui/components'
import { Icon, type MaterialIconName } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { roundToInt } from '@/lib/kt'

function objects(arr: JSONArray | null): JSONObject[] {
  if (arr == null) return []
  const out: JSONObject[] = []
  for (let i = 0; i < arr.length(); i++) { const o = arr.optJSONObject(i); if (o) out.push(o) }
  return out
}

// @android SectionTitle
function SectionTitle({ text }: { text: string }) {
  return <p className="type-title-small fb-bold fb-primary">{text}</p>
}

// @android SubTitle
function SubTitle({ text }: { text: string }) {
  return <p className="type-label-medium fb-muted">{text}</p>
}

// @android StatusIcon
function StatusIcon({ status }: { status: string }) {
  let icon: MaterialIconName = 'RemoveCircle'
  let tint = 'var(--color-outline)'
  if (status === 'done') { icon = 'CheckCircle'; tint = 'var(--literal-nursing-done-green)' }
  else if (status === 'partial') { icon = 'RemoveCircle'; tint = 'var(--literal-nursing-warning-amber)' }
  else if (status === 'missed') { icon = 'Error'; tint = 'var(--color-error)' }
  return <Icon name={icon} contentDescription={status} size={20} tint={tint} />
}

// @android VerdictBanner
function VerdictBanner({ verdict, oet }: { verdict: JSONObject | null; oet: JSONObject | null }) {
  const t = useT()
  const level = verdict?.optString('level') ?? ''
  const [bg, fg] = level === 'ready' ? ['var(--literal-nursing-ready-container)', 'var(--literal-nursing-ready-content)']
    : level === 'close' ? ['var(--literal-nursing-close-container)', 'var(--literal-nursing-close-content)']
      : level === 'not_yet' ? ['var(--color-error-container)', 'var(--color-on-error-container)']
        : ['var(--color-surface-variant)', 'var(--color-on-surface-variant)']
  const headline = verdict?.optString('headline') ?? ''
  const weakest = oet?.optJSONArray('weakest') ?? null
  const names: string[] = []
  if (weakest != null) for (let i = 0; i < weakest.length(); i++) { const n = t(weakest.optString(i)); if (n.trim() !== '') names.push(n) }
  return (
    <div className="fb-verdict" style={{ background: bg, color: fg }} data-testid="verdict-banner" data-level={level}>
      {oet != null ? (
        <>
          <div className="fb-row fb-gap-10 fb-baseline">
            <span className="type-headline-small fb-bold">{t('OET grade') + ' ' + oet.optString('grade')}</span>
            <span className="type-title-medium">{`≈ ${oet.optInt('scaled')} / 500`}</span>
          </div>
          <span className="type-label-medium">{t('Criteria total') + ` ${oet.optInt('raw')}/${oet.optInt('raw_max')}`}</span>
        </>
      ) : (
        <span className="type-headline-small fb-bold">
          {level === 'ready' ? t('Ready') : level === 'close' ? t('Nearly there') : level === 'not_yet' ? t('Not yet') : level === 'too_short' ? t('Too short to judge') : t('Nursing feedback')}
        </span>
      )}
      {headline.trim() !== '' && <span>{t(headline)}</span>}
      {names.length > 0 && level !== 'ready' && <span className="type-body-small">{t('Focus next:') + ' ' + names.join(', ')}</span>}
    </div>
  )
}

// @android CriterionRow
function CriterionRow({ criterion }: { criterion: JSONObject }) {
  const t = useT()
  const max = Math.max(criterion.optInt('max', 100), 1)
  const score = criterion.optDouble('score', NaN)
  const [showEvidence, setShowEvidence] = useState(false)
  const evidence = criterion.optString('evidence')
  return (
    <div className="fb-col fb-gap-2" data-testid="criterion">
      <div className="fb-row fb-between">
        <span className="fb-grow">{t(criterion.optString('label'))}</span>
        <span className="fb-bold">{Number.isFinite(score) ? `${roundToInt(score)}/${max}` : '—'}</span>
      </div>
      <LinearProgressIndicator progress={Number.isFinite(score) ? Math.min(1, Math.max(0, score / max)) : 0} ariaLabel={t(criterion.optString('label'))} />
      {evidence.trim() !== '' && (showEvidence
        ? <p className="type-body-small fb-muted">{evidence}</p>
        : <TextButton className="fb-why" onClick={() => setShowEvidence(true)}>{t('Why?')}</TextButton>)}
    </div>
  )
}

// @android CheckRow
function CheckRow({ check }: { check: JSONObject }) {
  const t = useT()
  const passed = check.optBoolean('passed')
  const detail = check.optString('detail')
  const tip = check.optString('tip')
  return (
    <div className="fb-row fb-gap-8 fb-top">
      <StatusIcon status={passed ? 'done' : 'missed'} />
      <div className="fb-grow fb-col">
        <span className="fb-semibold">{t(check.optString('label'))}</span>
        {detail.trim() !== '' && <span className="type-body-small">{t(detail)}</span>}
        {!passed && tip.trim() !== '' && <span className="type-body-small fb-primary">{t('Try:') + ' ' + tip}</span>}
      </div>
    </div>
  )
}

// @android NursingScorecardContent
/** Renders only when the JSON parses and has `framework`. */
export function NursingScorecardContent({ scorecardJson }: { scorecardJson: string }) {
  const t = useT()
  let card: JSONObject
  try { card = new JSONObject(scorecardJson) } catch { return null }
  if (!card.has('framework')) return null
  const oet = card.optJSONObject('oet')
  const verdict = card.optJSONObject('verdict')
  const criteria = objects(card.optJSONArray('criteria'))
  const tasks = objects(card.optJSONArray('task_items'))
  const flags = objects(card.optJSONArray('safety_flags'))
  const checks = objects(card.optJSONArray('checks'))
  const upgrades = objects(card.optJSONArray('line_upgrades'))
  const jargon = objects(card.optJSONArray('jargon'))
  const framework = card.optString('framework')
  const completion = card.optDouble('task_completion', NaN)
  return (
    <div className="fb-col fb-gap-12" data-testid="nursing-scorecard">
      <VerdictBanner verdict={verdict} oet={oet} />
      {flags.length > 0 && (
        <>
          <SectionTitle text={t('Safety')} />
          {flags.map((flag, i) => {
            const critical = flag.optString('severity') === 'critical'
            const quote = flag.optString('quote')
            return (
              <div key={i} className="fb-row fb-gap-8 fb-top">
                <Icon name={critical ? 'Error' : 'Warning'} contentDescription={null} size={20} tint={critical ? 'var(--color-error)' : 'var(--literal-nursing-warning-amber)'} />
                <div className="fb-grow fb-col">
                  <span className="fb-semibold">{flag.optString('issue')}</span>
                  {quote.trim() !== '' && <span className="type-body-small fb-italic">“{quote}”</span>}
                </div>
              </div>
            )
          })}
        </>
      )}
      {criteria.some((c) => !c.isNull('score') && c.has('score')) && (
        <>
          <SectionTitle text={oet != null || framework === 'oet' ? t('OET criteria') : t('Nursing rubric')} />
          {framework === 'oet' ? (
            <>
              <SubTitle text={t('Linguistic (0–6)')} />
              {criteria.filter((c) => c.optString('group') === 'linguistic').map((c, i) => <CriterionRow key={`l${i}`} criterion={c} />)}
              <SubTitle text={t('Clinical communication (0–3)')} />
              {criteria.filter((c) => c.optString('group') === 'clinical').map((c, i) => <CriterionRow key={`c${i}`} criterion={c} />)}
            </>
          ) : criteria.map((c, i) => <CriterionRow key={i} criterion={c} />)}
        </>
      )}
      {tasks.length > 0 && (
        <>
          <SectionTitle text={t("Your brief's tasks") + (Number.isFinite(completion) ? ` · ${roundToInt(completion * 100)}%` : '')} />
          {tasks.map((task, i) => {
            const status = task.optString('status')
            const ev = task.optString('evidence')
            return (
              <div key={i} className="fb-row fb-gap-8 fb-top" data-testid="task-item">
                <StatusIcon status={status} />
                <div className="fb-grow fb-col">
                  <span className="type-body-medium">{task.optString('item')}</span>
                  {ev.trim() !== '' && status !== 'done' && <span className="type-body-small fb-muted">{ev}</span>}
                </div>
              </div>
            )
          })}
        </>
      )}
      {checks.length > 0 && (
        <>
          <SectionTitle text={t('Nurse communication checks') + ` · ${checks.filter((c) => c.optBoolean('passed')).length}/${checks.length}`} />
          <p className="type-body-small fb-muted">{t('Detected from your words alone — evidence the behaviour happened, not a grade.')}</p>
          {checks.map((c, i) => <CheckRow key={i} check={c} />)}
        </>
      )}
      {jargon.length > 0 && (
        <>
          <SectionTitle text={t('Plain-language swaps')} />
          {jargon.map((hit, i) => {
            const count = hit.optInt('count', 1)
            return <p key={i} className="type-body-medium">{`“${hit.optString('term')}” → “${hit.optString('plain')}”` + (count > 1 ? `  ×${count}` : '')}</p>
          })}
        </>
      )}
      {upgrades.length > 0 && (
        <>
          <SectionTitle text={t('Say it better')} />
          {upgrades.map((u, i) => (
            <div key={i} className="fb-upgrade fb-col fb-gap-4">
              {u.optString('original').trim() !== '' && <span className="type-body-small fb-muted">“{u.optString('original')}”</span>}
              <span className="fb-semibold">{`→ ${u.optString('better')}`}</span>
              {u.optString('why').trim() !== '' && <span className="type-body-small">{u.optString('why')}</span>}
            </div>
          ))}
        </>
      )}
      {framework === 'oet' && (
        <p className="type-body-small fb-muted">{t("OET estimates are practice guidance from this app's own conversion, not an official OET result. Most regulators and CGFNS VisaScreen ask for Grade B (350) in Speaking — check your target body's current requirement.")}</p>
      )}
      <HorizontalDivider />
    </div>
  )
}
