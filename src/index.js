import 'dotenv/config'
import mongoose from 'mongoose'
import cron from 'node-cron'
import { buildApp } from './app.js'
import {
    MONGO_URI,
    PORT,
    POSTAL_INGEST_ENABLED,
    POSTAL_SYNC_CRON,
    SERVICE_NAME,
    SYNC_CRON,
    SYNC_TZ,
    assertSafeMongoUri
} from './config.js'
import { runSync, shouldSyncOnStartup } from './sync.js'
import { runPostalSync, shouldSyncPostalOnStartup } from './postal/sync.js'

assertSafeMongoUri()

const fastify = await buildApp()

await mongoose.connect(MONGO_URI)
console.log(`[db] Connected to MongoDB: ${MONGO_URI}`)

await fastify.listen({ port: PORT, host: '0.0.0.0' })
console.log(`[server] ${SERVICE_NAME} listening on port ${PORT}`)

if (!cron.validate(SYNC_CRON)) {
    console.error(`[cron] Invalid SYNC_CRON "${SYNC_CRON}" — daily ingest will not run`)
} else {
    cron.schedule(SYNC_CRON, () => {
        console.log(`[cron] Triggering CAOP sync (${SYNC_CRON} ${SYNC_TZ})...`)
        runSync().catch(err => console.error('[cron] Sync error:', err.message))
    }, { scheduled: true, timezone: SYNC_TZ })
    console.log(`[cron] Scheduled daily ingest at ${SYNC_CRON} (${SYNC_TZ})`)
}

if (POSTAL_INGEST_ENABLED) {
    if (!cron.validate(POSTAL_SYNC_CRON)) {
        console.error(`[cron] Invalid POSTAL_SYNC_CRON "${POSTAL_SYNC_CRON}" — postal ingest will not run`)
    } else {
        cron.schedule(POSTAL_SYNC_CRON, () => {
            console.log(`[cron] Triggering postal sync (${POSTAL_SYNC_CRON} ${SYNC_TZ})...`)
            runPostalSync().catch(err => console.error('[cron] Postal sync error:', err.message))
        }, { scheduled: true, timezone: SYNC_TZ })
        console.log(`[cron] Scheduled postal ingest at ${POSTAL_SYNC_CRON} (${SYNC_TZ})`)
    }
} else {
    console.log('[postal] Ingest disabled (set POSTAL_INGEST_ENABLED=true after DevOps confirms disk)')
}

if (await shouldSyncOnStartup()) {
    console.log('[sync] Data missing or older than startup max age — running ingest')
    setImmediate(() => {
        runSync().catch(err => console.error('[sync] Initial sync error:', err.message))
    })
} else {
    console.log('[sync] Recent data present — skipping startup ingest')
}

if (await shouldSyncPostalOnStartup()) {
    console.log('[postal] POSTAL_INGEST_ENABLED — running BNM/OSM ingest')
    setImmediate(() => {
        runPostalSync().catch(err => console.error('[postal] Initial sync error:', err.message))
    })
} else {
    console.log('[postal] Startup postal ingest skipped')
}
