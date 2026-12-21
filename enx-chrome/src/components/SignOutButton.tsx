import { useAuthSession } from '@/lib/auth'
import { ArrowRightOnRectangleIcon } from '@heroicons/react/24/outline'

/** The popup's sign-out button. */
export default function SignOutButton() {
  const { signOut, pending } = useAuthSession()

  return (
    <button
      type="button"
      title="Sign out"
      aria-label="Sign out"
      onClick={() => void signOut()}
      disabled={!!pending}
      className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-muted hover:text-foreground active:bg-muted focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50"
    >
      <ArrowRightOnRectangleIcon className="h-[18px] w-[18px]" />
    </button>
  )
}
