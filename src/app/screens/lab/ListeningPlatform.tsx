// Audio seam for ListeningLabScreen.kt: device TTS, PCM playback and one-shot completion.
import { createContext, useContext } from 'react'
import type { PcmPlayback } from '@/app/screens/shared/speechPractice'
import { browserSpeechPracticePlatform } from '@/pwa/speechPracticePlatform'

export interface ListeningPlatform {
  ttsReady(): boolean
  onTtsReadyChange(listener: () => void): () => void
  speakDevice(text: string, rate: number, done: () => void): void
  stopDevice(): void
  playPcm(pcm: Uint8Array, sampleRate: number, done: () => void): PcmPlayback | null
}

const pcmPlayer = browserSpeechPracticePlatform()
export const browserListeningPlatform: ListeningPlatform = {
  ttsReady() { return typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined' && speechSynthesis.getVoices().some((v) => v.lang.toLowerCase().startsWith('en')) },
  onTtsReadyChange(listener) {
    if (typeof speechSynthesis === 'undefined') return () => {}
    speechSynthesis.addEventListener?.('voiceschanged', listener)
    return () => speechSynthesis.removeEventListener?.('voiceschanged', listener)
  },
  speakDevice(text, rate, done) {
    if (typeof speechSynthesis === 'undefined') return
    speechSynthesis.cancel()
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'en-US'; u.rate = rate
    u.onend = done; u.onerror = done
    speechSynthesis.speak(u)
  },
  stopDevice() { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel() },
  playPcm: (pcm, sampleRate, done) => pcmPlayer.playPcm(pcm, sampleRate, done),
}

export const ListeningPlatformContext = createContext<ListeningPlatform | null>(null)
export function useListeningPlatform(): ListeningPlatform { return useContext(ListeningPlatformContext) ?? browserListeningPlatform }
