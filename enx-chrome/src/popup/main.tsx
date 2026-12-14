import { createReportingRoot } from '@/lib/errorReporting'
import { startPageTheme } from '@/lib/pageTheme'
import Popup from './Popup'

const container = document.getElementById('root')
if (container) {
  const root = createReportingRoot(container, 'popup')
  // ADR-087 Decision 8: render with the stored theme already on <html>.
  void startPageTheme().ready.then(() => root.render(<Popup />))
}
