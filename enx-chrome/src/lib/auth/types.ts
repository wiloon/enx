// Auth adapter types for enx-chrome (ADR-036 Decision 3).

import type { ReactElement, ReactNode } from 'react'
import type { AuthConfig, AuthProviderId } from '@/lib/auth/config'
import type { SessionSync } from '@/lib/sessionSync'

export type { AuthConfig, AuthProviderId }

/** Stable account subject used for per-account local storage keys. */
export type AuthSubject = string

export interface AuthUser {
  id: AuthSubject
  fullName: string | null
  username: string | null
  primaryEmail: string | null
}

export interface AuthSessionView {
  /** The last confirmed view is retained when the worker cannot verify it. */
  observationFailed?: boolean
  isLoaded: boolean
  isSignedIn: boolean
  user: AuthUser | null
  sessionId: string | null
}

/** A loaded provider session exposed to the worker. */
export interface AuthClient {
  hasSession: () => boolean
  classifySession: () => Promise<SessionSync>
  subject: () => AuthSubject | null
  sessionId?: () => string | null
  getToken: (options?: { forceRefresh?: boolean }) => Promise<string | null>
}

export interface SessionChangeListener {
  /** Announce a pending observation synchronously, before rebuilding the client. */
  onChange: (pending: Promise<AuthClient>) => Promise<void>
  synchronize: () => Promise<AuthClient>
  cachedClient: () => Promise<AuthClient> | null
}

export type AuthorizationOutcome =
  | { success: true; session?: AuthSessionView }
  | { success: false; outcome: 'cancelled' | 'error'; session: AuthSessionView }

export interface WorkerAuthAdapter {
  openWebSignIn: (
    openWebsite: () => Promise<{ success: true }>
  ) => Promise<AuthorizationOutcome>
  signOut?: (localCleanup: () => Promise<void>) => Promise<AuthorizationOutcome>
  sessionView?: () => Promise<AuthSessionView>
  createClient: () => Promise<AuthClient>
  /** Register provider notifications synchronously so they wake an MV3 worker. */
  registerSessionChangeListener: (listener: SessionChangeListener) => void
  invalidateSessionSnapshot: () => void
  resetSessionChanges: () => void
}

export interface PopupAuthAdapter {
  Provider: (props: { children: ReactNode }) => ReactElement
}
