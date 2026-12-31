// Give the two controls distinct labels in each catalog so render tests can
// tell which control and language supplied the copy.
jest.mock('../../messages/en.json', () => ({
  ...jest.requireActual('../../messages/en.json'),
  FeedbackControls: {
    accountMenu: 'Write to the account team',
    help: 'Send Help feedback',
  },
}))

jest.mock('../../messages/zh.json', () => ({
  ...jest.requireActual('../../messages/zh.json'),
  FeedbackControls: { accountMenu: '发送账号反馈', help: '发送帮助反馈' },
}))

export {}
