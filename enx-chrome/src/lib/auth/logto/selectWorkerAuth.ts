import type { AuthConfig } from '@/lib/auth/config'
import type { WorkerAuthAdapter } from '@/lib/auth/types'
import { createLogtoWorkerAuth } from './workerAuth'

export function selectWorkerAuth(auth: AuthConfig): WorkerAuthAdapter {
  if (auth.provider !== 'logto') throw new Error('Expected Logto auth config')
  return createLogtoWorkerAuth(auth)
}
