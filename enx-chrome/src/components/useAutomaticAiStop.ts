import { useRef, useState } from 'react'
import { stopAutomaticAiLookup } from '@/lib/aiLookup'

type StopState = 'idle' | 'saving' | 'stopped' | 'failed'

export function useAutomaticAiStop() {
  const [state, setState] = useState<StopState>('idle')
  const current = useRef<StopState>('idle')
  const stop = async () => {
    if (current.current === 'saving' || current.current === 'stopped') return
    current.current = 'saving'
    setState('saving')
    current.current = (await stopAutomaticAiLookup()) ? 'stopped' : 'failed'
    setState(current.current)
  }
  return { state, stop, isIdle: () => current.current === 'idle' }
}

export type AutomaticAiStop = ReturnType<typeof useAutomaticAiStop>
