// The site header's HeaderAuthLinks reads the auth context, which a component
// test does not mount. A signed-out visitor whose auth state has loaded:
//   jest.mock('@/auth/context', () =>
//     jest.requireActual('@/test-utils/signedOutAuth')
//   )
export const useAuthContext = () => ({ isLoaded: true, isSignedIn: false })
