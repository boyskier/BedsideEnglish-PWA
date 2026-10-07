// android.widget.Toast for the web: a transient bottom message that outlives the screen that
// raised it (SETTINGS_GUIDE_REPORTS.md §8 "Toasts": ~2 s, above the home indicator).
export const TOAST_LENGTH_SHORT_MS = 2000

export function showToast(message: string, durationMs: number = TOAST_LENGTH_SHORT_MS, doc: Document = document): void {
  doc.querySelectorAll('.app-toast').forEach((el) => el.remove()) // a new toast replaces the old one
  const el = doc.createElement('div')
  el.className = 'app-toast'
  el.setAttribute('role', 'status')
  el.textContent = message
  doc.body.appendChild(el)
  setTimeout(() => el.remove(), durationMs)
}
