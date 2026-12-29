import { readBuildEnv } from './buildEnv'

export const readingPositionsEnabled = () =>
  readBuildEnv('VITE_READING_POSITIONS_ENABLED') === 'true'
