// Polite live region for status changes (DESIGN_SYSTEM.md §7): connecting, reconnecting, AI
// speaking, error are announced once; an unchanged status is not re-announced, and partial
// transcripts must never be passed here.
import { useEffect, useRef, useState } from 'react'

export function LiveStatus({ status }: { status: string | null }) {
  const [announced, setAnnounced] = useState('')
  const last = useRef<string | null>(null)
  useEffect(() => {
    if (!status || status === last.current) return
    last.current = status
    setAnnounced(status)
  }, [status])
  return (
    <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
      {announced}
    </div>
  )
}
