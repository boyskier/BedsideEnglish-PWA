// Web replacement for Android's `rememberEnglishTts()` / TextToSpeech used by the live screen
// (opening scaffold "Hear it first", guided cue "Listen"). `speechSynthesis` with an English voice;
// `ready` stays false until voices are loaded, mirroring Android's `ttsReady` (LIVE_SESSION.md §8).
import { useEffect, useState } from 'react'

export interface EnglishTts {
  ready: boolean
  /** Speak with QUEUE_FLUSH semantics (cancel anything queued first). */
  speak(text: string): void
}

function synth(): SpeechSynthesis | null {
  try { return typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null } catch { return null }
}

function englishVoice(s: SpeechSynthesis): SpeechSynthesisVoice | null {
  const voices = s.getVoices()
  return voices.find((v) => v.lang === 'en-US') ?? voices.find((v) => v.lang.toLowerCase().startsWith('en')) ?? null
}

export function useEnglishTts(enabled = true): EnglishTts {
  const [ready, setReady] = useState(() => {
    const s = synth()
    return enabled && s != null && englishVoice(s) != null
  })
  useEffect(() => {
    const s = synth()
    if (!enabled || s == null) return
    const update = () => setReady(englishVoice(s) != null)
    update()
    s.addEventListener?.('voiceschanged', update)
    return () => s.removeEventListener?.('voiceschanged', update)
  }, [enabled])
  return {
    ready,
    speak(text: string) {
      const s = synth()
      if (s == null || typeof SpeechSynthesisUtterance === 'undefined') return
      s.cancel()
      const u = new SpeechSynthesisUtterance(text)
      const voice = englishVoice(s)
      if (voice) u.voice = voice
      u.lang = voice?.lang ?? 'en-US'
      s.speak(u)
    },
  }
}
