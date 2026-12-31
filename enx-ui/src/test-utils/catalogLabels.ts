// Give the destinations and feedback controls distinct labels in each catalog so render tests can
// tell which entry and language supplied the copy.
jest.mock('../../messages/en.json', () => ({
  ...jest.requireActual('../../messages/en.json'),
  AppDestinations: {
    savedPages: 'Article Archive',
    settings: 'Account Preferences',
  },
  FeedbackControls: {
    accountMenu: 'Write to the account team',
    help: 'Send Help feedback',
  },
}))

jest.mock('../../messages/zh.json', () => ({
  ...jest.requireActual('../../messages/zh.json'),
  AppDestinations: { savedPages: '文章归档测试', settings: '账号偏好测试' },
  FeedbackControls: { accountMenu: '发送账号反馈', help: '发送帮助反馈' },
}))

export {}
