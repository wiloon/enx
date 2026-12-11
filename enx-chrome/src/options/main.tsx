import { createReportingRoot } from '@/lib/errorReporting'
import Options from './Options'

const container = document.getElementById('root')
if (container) {
  const root = createReportingRoot(container, 'options')
  root.render(<Options />)
}
