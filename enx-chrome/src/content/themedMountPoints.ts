// ADR-087: the elements inside each content-script shadow root that carry the
// `.dark` class (a class cannot go on a shadow root itself). `track` tags one
// with the theme now; `retag` re-tags every one still alive after a change.

import type { Theme } from '@/lib/theme'

export interface ThemedMountPoints {
  /** Tags `element` for `current()` and keeps it tagged on every change. */
  track: (element: HTMLElement) => void
  retag: (theme: Theme) => void
}

export function createThemedMountPoints(
  current: () => Theme
): ThemedMountPoints {
  // Weak, so an overlay the page has dropped can be collected.
  const refs = new Set<WeakRef<HTMLElement>>()
  return {
    track: element => {
      element.classList.toggle('dark', current() === 'dark')
      refs.add(new WeakRef(element))
    },
    retag: theme => {
      for (const ref of refs) {
        const element = ref.deref()
        if (!element) refs.delete(ref)
        else element.classList.toggle('dark', theme === 'dark')
      }
    },
  }
}
