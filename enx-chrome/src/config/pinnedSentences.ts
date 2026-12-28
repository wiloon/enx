import { readBuildEnv } from './buildEnv'

export const pinnedSentencesEnabled = () =>
  readBuildEnv('VITE_PINNED_SENTENCES_ENABLED') === 'true'
