import { createReportingRoot } from '@/lib/errorReporting'
import Popup from './Popup'

const container = document.getElementById('root')
if (container) {
  const root = createReportingRoot(container, 'popup')
  root.render(<Popup />)
}
