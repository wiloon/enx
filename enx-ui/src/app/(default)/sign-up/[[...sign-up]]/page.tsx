import { getAuthAdapter } from '@/auth'
import AuthPageFrame from '@/components/site/AuthPageFrame'

export default function SignUpPage() {
  const { SignUpBody } = getAuthAdapter()

  return (
    <AuthPageFrame>
      <SignUpBody />
    </AuthPageFrame>
  )
}
