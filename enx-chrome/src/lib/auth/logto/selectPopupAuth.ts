import type { AuthConfig } from '@/lib/auth/config'
import type { PopupAuthAdapter } from '@/lib/auth/types'
import { LogtoPopupAuthProvider } from './popupAuth'

export function selectPopupAuth(auth: AuthConfig): PopupAuthAdapter {
  if (auth.provider !== 'logto') throw new Error('Expected Logto auth config')
  return { Provider: LogtoPopupAuthProvider }
}
