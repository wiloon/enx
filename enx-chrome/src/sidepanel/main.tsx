import { createReportingRoot } from '@/lib/errorReporting'
import SidePanel from './SidePanel'

const container = document.getElementById('root')
if (container) {
  const root = createReportingRoot(container, 'sidepanel')
  root.render(<SidePanel />)
}
