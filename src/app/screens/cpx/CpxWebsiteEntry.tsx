// PWA-only additions to the Android CPX home, requested for website study links.
import { useState } from 'react'
import { AlertDialog, Button, OutlinedButton, TextButton } from '@/ui/components'
import type { KmleCpxItem, KmleCpxPresentation } from '@/domain/analysis/KmleCpx'
import type { CpxEntry } from '@/pwa/cpxEntry'

function StudyItem({ item }: { item: KmleCpxItem }) {
  const applies: Record<string, string> = {
    female: '여성', male: '남성', child: '소아', adult: '성인',
    female_reproductive_age: '가임기 여성', female_over_45: '45세 이상 여성',
  }
  return <div className="cpx-col cpx-gap-4">
    <p className="type-body-medium">{item.text}</p>
    {item.conditional && <p className="type-body-small cpx-muted">상황에 따라 선택</p>}
    {item.applies && <p className="type-body-small cpx-muted">적용 조건: {applies[item.applies] ?? item.applies}</p>}
    {item.say && <details><summary>질문·설명 예문</summary><p className="type-body-medium">{item.say}</p></details>}
  </div>
}

export function CpxWebsiteEntry({ entry, presentation, preparing, onPrepare, onClear }: {
  entry: CpxEntry; presentation?: KmleCpxPresentation; preparing: boolean; onPrepare: () => void; onClear: () => void
}) {
  const [studying, setStudying] = useState(false)
  return <section className="cpx-entry-notice" aria-label="연결된 임상표현">
    <h2 className="type-title-large">{entry.error ? entry.title : `${entry.title} 연습`}</h2>
    {!entry.error && <p className="type-body-medium">웹페이지에서 선택한 임상표현을 찾았습니다. 먼저 문제지를 확인하거나 체크리스트를 공부하세요.</p>}
    {presentation && <div className="cpx-row cpx-wrap cpx-gap-8">
      <Button disabled={preparing} onClick={onPrepare}>이 임상표현 연습 준비</Button>
      <OutlinedButton onClick={() => setStudying((it) => !it)}>{studying ? '체크리스트 접기' : '체크리스트 공부하기'}</OutlinedButton>
    </div>}
    {studying && presentation && <div className="cpx-col cpx-gap-8">
      <h3 className="type-title-medium">문진</h3>
      {presentation.history.map((item) => <StudyItem key={item.id} item={item} />)}
      <h3 className="type-title-medium">신체진찰</h3>
      {presentation.physicalExam.map((item) => <StudyItem key={item.id} item={item} />)}
      {!presentation.physicalExam.length && <p className="type-body-medium">임상표현별 별도 신체진찰 항목이 없습니다.</p>}
    </div>}
    <TextButton onClick={onClear}>전체 임상표현 보기</TextButton>
  </section>
}

export function CpxWebsiteKeyDialog({ onSettings, onDemo, onDismiss }: { onSettings: () => void; onDemo: () => void; onDismiss: () => void }) {
  return <AlertDialog
    onDismissRequest={onDismiss}
    title="AI 환자 연결하기"
    text="이 임상표현의 AI 환자와 채점에는 Gemini API 키가 필요합니다. 설정을 마쳐도 선택한 임상표현은 유지됩니다. 키 없이 시작하면 오프라인 체험이며 AI 대화·채점은 제공되지 않습니다."
    confirmButton={<Button onClick={onSettings}>API 키 설정하기</Button>}
    dismissButton={<div className="cpx-col"><TextButton onClick={onDemo}>키 없이 체험 환자로 시작</TextButton><TextButton onClick={onDismiss}>돌아가기</TextButton></div>}
  />
}
