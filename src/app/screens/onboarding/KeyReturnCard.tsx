// PWA-ONLY (DRIFT_LOG 2026-12-26, ANDROID_ODDITIES ONB-KEY-1): the top of the wizard's connect step once
// the learner has been to AI Studio. One button pastes, checks and starts. On Android the app keeps its
// place behind the browser; a web learner comes back to a page that has to say what to do next.
//
// The bundled locale files are shared byte for byte with Android, so the new sentences exist in English
// and Korean only. Other display languages reuse the wizard's own translated lines.
import { Button, CircularProgressIndicator } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { UnlockSheet } from '@/domain/analysis/UnlockSheet'
import { ProviderStatus } from '@/domain/api/ModelsFetcher'

export type PasteProblem = 'unreadable' | 'not_a_key'

/** Stricter than the typed check: a clipboard can hold a link or a message, which must not be sent anywhere. */
export const looksLikeCopiedKey = (v: string): boolean => /^[A-Za-z0-9._-]+$/.test(v) && UnlockSheet.looksLikeGeminiKey(v)

export interface ConnectExtraCopy {
  title: string
  body: string | null
  paste: string
  iosHint: string | null
  noCard: string | null
  problem: Record<PasteProblem, string>
}

const EN: ConnectExtraCopy = {
  title: 'Copied your key?',
  body: "Tap the button below. We'll check the key and start right away.",
  paste: 'Paste my key and start',
  iosHint: 'If your iPhone shows a “Paste” bubble, tap it to allow.',
  noCard: 'No credit card is needed.',
  problem: {
    unreadable: "We couldn't read what you copied. Press and hold the key field below, then choose Paste.",
    not_a_key: "What you copied isn't a key. In AI Studio, copy the key itself, then tap paste again.",
  },
}

const KO: ConnectExtraCopy = {
  title: '키를 복사하셨나요?',
  body: '아래 버튼을 누르세요. 확인이 끝나면 바로 시작합니다.',
  paste: '복사한 키 붙여넣고 시작',
  iosHint: '‘붙여넣기’ 확인이 뜨면 한 번 더 눌러 주세요.',
  noCard: '카드 등록은 필요 없어요.',
  problem: {
    unreadable: '복사한 내용을 읽지 못했어요. 아래 입력칸을 길게 눌러 직접 붙여넣어 주세요.',
    not_a_key: '복사된 내용이 키가 아니에요. AI Studio에서 키를 복사한 뒤 다시 눌러 주세요.',
  },
}

export function connectExtraCopy(language: string, t: (key: string) => string): ConnectExtraCopy {
  if (language === 'en') return EN
  if (language === 'ko') return KO
  return {
    title: t('onboarding.v2.setup_paste'),
    body: null,
    paste: t('onboarding.v2.paste'),
    iosHint: null,
    noCard: null,
    problem: { unreadable: t('onboarding.v2.setup_paste'), not_a_key: t('onboarding.v2.format_error') },
  }
}

export function KeyReturnCard({ copy, isIos, problem, status, onPaste }: {
  copy: ConnectExtraCopy; isIos: boolean; problem: PasteProblem | null; status: ProviderStatus | null; onPaste: () => void
}) {
  const t = useT()
  const verifying = status === ProviderStatus.VERIFYING
  // The polite status region further down announces the check; this repeats its title where the tap was.
  const failure = status === ProviderStatus.INVALID_KEY ? t('onboarding.v2.invalid_title')
    : status === ProviderStatus.ERROR ? t('onboarding.v2.network_title') : null
  return (
    <section className="onb-return" data-testid="onb-key-return" aria-labelledby="onb-key-return-title">
      <h2 id="onb-key-return-title" className="onb-return__title type-title-large">{copy.title}</h2>
      {copy.body && <p className="onb-return__body type-body-medium">{copy.body}</p>}
      <Button fullWidth shape={14} className="onb-return__paste" disabled={verifying} onClick={onPaste}>
        {verifying
          ? <CircularProgressIndicator size={18} strokeWidth={2} color="currentColor" ariaLabel={null} />
          : <Icon name="ContentPaste" contentDescription={null} size={20} />}
        <span className="onb-bold">{verifying ? t('onboarding.v2.verifying') : copy.paste}</span>
      </Button>
      {isIos && copy.iosHint && <p className="onb-return__hint type-body-small">{copy.iosHint}</p>}
      {problem && <p className="onb-paste-problem type-body-small" role="alert">{copy.problem[problem]}</p>}
      {!problem && failure && <p className="onb-paste-problem type-body-small">{failure}</p>}
    </section>
  )
}
