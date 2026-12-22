import { useEffect, useState } from 'react'
import type { Theme } from '@/lib/theme'

const pageTheme = (): Theme =>
  document.documentElement.classList.contains('dark') ? 'dark' : 'light'

// Follow the page bootstrap's effective theme for the highlight <style>.
// The page watcher owns policy retrieval and lease expiry.
export function useResolvedTheme(): Theme {
  const [theme, setTheme] = useState<Theme>(pageTheme)
  useEffect(() => {
    const update = () => setTheme(pageTheme())
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    })
    update()
    return () => observer.disconnect()
  }, [])
  return theme
}
