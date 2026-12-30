// ui/screens/KmleOsceScreen.kt: 기본진료술기 (S55) — the nine skills by group — and one skill's
// checklist with a 12-minute self-check (S56). The app cannot grade hand skills, so this is a
// self-checklist with a timer, chimes at 10:00 and 12:00 and a "missed key steps" review.
// KOREAN_CPX.md §2.11, §8 (wake lock, Web Audio chime). Korean-only copy.
import { useEffect, useState } from 'react'
import { Button, Checkbox, CircularProgressIndicator, IconButton, OutlinedButton } from '@/ui/components'
import { useSaveable } from '@/ui/theme/saveable'
import type { MainViewModel } from '@/state/MainViewModel'
import { KmleOsce, type KmleOsceSkill } from '@/domain/analysis/KmleOsce'
import { StationChime } from '@/domain/ui/StationChime'
import { ktIsBlank } from '@/lib/kt'
import { groupBy, mmss } from './cpxModel'
import { useCpxPlatform } from './CpxPlatform'
import { useCpxBack, type SetBackHandler } from './KmleCpxWidgets'
import './cpx.css'

/** The OSCE station limit in seconds (12 minutes). */
export const OSCE_LIMIT_SECONDS = 12 * 60

// @android KmleOsceScreen
export function KmleOsceScreen({ viewModel: vm, onClose, setBackHandler }: { viewModel: MainViewModel; onClose: () => void; setBackHandler?: SetBackHandler }) {
  const [skills, setSkills] = useState<KmleOsceSkill[] | null>(null)
  useEffect(() => {
    let alive = true
    void vm.loadKmleOsceSkills().then((list) => { if (alive) setSkills(list) })
      .catch((e: unknown) => vm.handleUiException('loading the OSCE checklists', e))
    return () => { alive = false }
  }, [vm])
  const [openId, setOpenId] = useSaveable<string | null>('cpx:osce:openId', null)
  const open = skills?.find((it) => it.id === openId) ?? null
  useCpxBack(setBackHandler, open != null ? () => setOpenId(null) : onClose)

  if (open != null) return <OsceSkillSheet skill={open} onBack={() => setOpenId(null)} />

  return (
    <div className="cpx-screen cpx-osce cpx-gap-10" data-testid="cpx-osce">
      <div className="cpx-col">
        <div className="cpx-row cpx-center">
          <IconButton icon="ArrowBack" contentDescription="뒤로" onClick={onClose} />
          <h1 className="type-title-large cpx-black">기본진료술기 (OSCE)</h1>
        </div>
        <p className="type-body-small cpx-muted">
          시험의 10번째 방은 모형이나 표준화 환자에게 술기를 하는 12분 스테이션입니다. 손기술은 앱이 채점할 수 없어서, 실제로 연습할 때 옆에 두고 단계를 체크하는 셀프 체크리스트로 준비했어요.
        </p>
      </div>
      {skills == null ? <CircularProgressIndicator ariaLabel="불러오는 중" />
        : skills.length === 0 ? <p className="type-body-large">술기 자료가 아직 없어요.</p>
          : [...groupBy(skills, (it) => it.group)].map(([group, rows]) => (
            <section key={`g_${group}`} className="cpx-col cpx-gap-10 cpx-card-group" data-group={group}>
              <h2 className="cpx-group-header type-title-small cpx-bold cpx-primary" data-testid="cpx-osce-group">{group}</h2>
              {rows.map((skill) => (
                <button key={`osce_${skill.id}`} type="button" className="cpx-card cpx-card--study" onClick={() => setOpenId(skill.id)} data-testid="cpx-osce-skill" data-skill-id={skill.id}>
                  <span className="cpx-col cpx-grow">
                    <span className="type-title-small cpx-bold">{skill.title}</span>
                    <span className="type-body-small cpx-muted">{`${skill.steps.length}단계 · 핵심 ${skill.steps.filter((it) => it.key).length}개`}</span>
                  </span>
                </button>
              ))}
            </section>
          ))}
    </div>
  )
}

// @android OsceSkillSheet
/** S56: scenario, the 12-minute self-check timer, the missed key steps, and the phased checklist. */
export function OsceSkillSheet({ skill, onBack }: { skill: KmleOsceSkill; onBack: () => void }) {
  const platform = useCpxPlatform()
  const key = (name: string) => `cpx:osce:${skill.id}:${name}`
  const [tickedList, setTickedList] = useSaveable<string[]>(key('ticked'), [])
  const [running, setRunning] = useSaveable(key('running'), false)
  const [startedAt, setStartedAt] = useSaveable(key('startedAt'), 0)
  const [finished, setFinished] = useSaveable(key('finished'), false)
  const [elapsed, setElapsed] = useState(0)
  const limit = OSCE_LIMIT_SECONDS
  const ticked = new Set(tickedList)

  useEffect(() => () => platform.keepScreenOn(false), [platform])
  useEffect(() => {
    platform.keepScreenOn(running)
    if (!running) return
    let warned = false
    let stopped = false
    const tick = () => {
      if (stopped) return
      const now = Math.trunc((platform.now() - startedAt) / 1000)
      setElapsed(now)
      if (!warned && now >= limit - 120) {
        warned = true
        void StationChime.play(false)
      }
      if (now >= limit) {
        stopped = true
        void StationChime.play(true)
        setRunning(false)
        setFinished(true)
      }
    }
    tick()
    const id = setInterval(tick, 500)
    return () => clearInterval(id)
  }, [running, startedAt, limit, platform, setRunning, setFinished])

  const toggle = (id: string) => setTickedList(ticked.has(id) ? tickedList.filter((it) => it !== id) : [...tickedList, id])
  const check = KmleOsce.selfCheck(skill, ticked)
  const clockShown = running || finished

  return (
    <div className="cpx-screen cpx-screen--narrow cpx-gap-10" data-testid="cpx-osce-sheet" data-skill-id={skill.id}>
      <div className="cpx-row cpx-center">
        <IconButton icon="ArrowBack" contentDescription="뒤로" onClick={onBack} />
        <div className="cpx-col cpx-grow">
          <h1 className="type-title-large cpx-black">{skill.title}</h1>
          <p className="type-body-small">{ktIsBlank(skill.officialSkill) ? skill.group : skill.officialSkill}</p>
        </div>
      </div>
      {!ktIsBlank(skill.scenario) && (
        <section className="cpx-sheet cpx-sheet--osce" data-testid="cpx-osce-scenario">
          <p className="type-body-large cpx-black">문제 (제한시간 12분)</p>
          <p className="type-body-medium cpx-top-6">{skill.scenario}</p>
        </section>
      )}
      <section className="cpx-osce-timer" data-testid="cpx-osce-timer">
        <div className="cpx-col cpx-grow">
          <p className={`type-body-large cpx-bold${elapsed >= limit - 120 && clockShown ? ' cpx-clock-warning' : ''}`} data-testid="cpx-osce-clock" role="timer">
            {clockShown ? `${mmss(elapsed)} / 12:00` : '셀프 체크 12:00'}
          </p>
          <p className="type-body-small" data-testid="cpx-osce-progress">{`체크 ${check.done} / ${check.total} (${check.percent}%)`}</p>
        </div>
        {!running ? (
          <Button onClick={() => {
            setTickedList([])
            setFinished(false)
            setElapsed(0)
            setStartedAt(platform.now())
            setRunning(true)
          }}>{finished ? '다시' : '시작'}</Button>
        ) : (
          <OutlinedButton onClick={() => { setRunning(false); setFinished(true) }}>끝</OutlinedButton>
        )}
      </section>
      {finished && check.missedKey.length > 0 && (
        <section className="cpx-osce-missed" data-testid="cpx-osce-missed">
          <p className="type-body-large cpx-black">빠뜨린 핵심 단계</p>
          {check.missedKey.map((it) => <p key={it.id} className="type-body-small">{`• ${it.text}`}</p>)}
        </section>
      )}
      {skill.equipment.length > 0 && <p className="type-body-small" data-testid="cpx-osce-equipment">{'준비물: ' + skill.equipment.join(', ')}</p>}
      {KmleOsce.PHASES.map((phase) => {
        const steps = skill.steps.filter((it) => it.phase === phase)
        if (steps.length === 0) return null
        return (
          <section key={`phase_${phase}`} className="cpx-col cpx-gap-10" data-phase={phase}>
            <h2 className="type-title-small cpx-bold cpx-primary" data-testid="cpx-osce-phase">{phase}</h2>
            {steps.map((step) => (
              <Checkbox
                key={`step_${step.id}`}
                className="cpx-osce-step"
                checked={ticked.has(step.id)}
                onCheckedChange={() => toggle(step.id)}
                data-step-id={step.id}
                label={
                  <span className="cpx-col">
                    <span className={`type-body-medium ${step.key ? 'cpx-bold cpx-tone--missed cpx-tone-text' : 'cpx-normal'}`} data-key-step={String(step.key)}>{step.text + (step.key ? ' ★' : '')}</span>
                    {!ktIsBlank(step.say) && <span className="type-body-small cpx-primary">{`"${step.say}"`}</span>}
                  </span>
                }
              />
            ))}
          </section>
        )
      })}
      {skill.commonErrors.length > 0 && (
        <section className="cpx-osce-note" data-testid="cpx-osce-errors">
          <p className="type-body-large cpx-black">자주 하는 실수</p>
          {skill.commonErrors.map((it, i) => <p key={i} className="type-body-small">{`• ${it}`}</p>)}
        </section>
      )}
      {skill.notes.length > 0 && (
        <section className="cpx-osce-note" data-testid="cpx-osce-notes">
          <p className="type-body-large cpx-black">꼭 기억할 것</p>
          {skill.notes.map((it, i) => <p key={i} className="type-body-small">{`• ${it}`}</p>)}
        </section>
      )}
      <div className="cpx-spacer-24" />
    </div>
  )
}
