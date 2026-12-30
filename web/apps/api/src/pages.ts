import { createApiApp } from './app'
import { chatRoutes } from './routes/chat'
import { marketRoutes } from './routes/market'
import { portfolioRoutes } from './routes/portfolio'
import { settingsRoutes } from './routes/settings'
import { shadowLedgerRoutes } from './routes/shadow-ledger'

// Sandbox-less compatibility app for tests and self-hosted runtimes.
const app = createApiApp()

app.route('/api/chat', chatRoutes)
app.route('/api/market', marketRoutes)
app.route('/api/portfolio', portfolioRoutes)
app.route('/api/settings', settingsRoutes)
app.route('/api/shadow-ledger', shadowLedgerRoutes)

export default app
