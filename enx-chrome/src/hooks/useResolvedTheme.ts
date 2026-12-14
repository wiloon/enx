import { useEffect, useState } from 'react'
import { extensionThemeDeps } from '@/lib/pageTheme'
import type { Theme } from '@/lib/theme'
import { watchTheme } from '@/lib/themeWatch'

// The page's resolved theme as React state, for the parts that paint outside
// CSS tokens (the side panel's highlight <style>). Starts from what the page
// bootstrap already put on <html>.
export function useResolvedTheme(): Theme {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  )
  useEffect(() => {
    const watch = watchTheme(extensionThemeDeps(), setTheme)
    return watch.stop
  }, [])
  return theme
}
