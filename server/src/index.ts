import { Gateway } from './gateway/gateway'
import { DEFAULT_CONFIG } from '@bnb/shared'

const port = Number(process.env.PORT ?? 3000)
const gateway = new Gateway(DEFAULT_CONFIG)

gateway
  .listen(port, '0.0.0.0')
  .then((p) => {
    console.log(`[bnb] gateway listening on :${p} (20Hz sim / 10Hz snapshot, in-memory rooms)`)
  })
  .catch((err) => {
    console.error('[bnb] failed to start', err)
    process.exit(1)
  })
