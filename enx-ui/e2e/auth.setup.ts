// ADR-109: signs in once per run and saves the session for the
// `chromium-signed-in` project. Only in the run when Clerk credentials exist.

import {
  authStatePath,
  writeStateAtomically,
  type StorageStateSnapshot,
} from './auth-state'
import { hasClerkUser, signInOnce, test as setup } from './fixtures'

setup('signs in once and saves the session', async ({ page, clerkTesting }) => {
  await clerkTesting()
  await page.goto('/')
  await signInOnce(page, 'setup')
  if (!(await hasClerkUser(page))) {
    throw new Error('Setup sign-in finished but window.Clerk.user is missing')
  }
  writeStateAtomically(
    authStatePath(),
    (await page.context().storageState()) as StorageStateSnapshot
  )
})
