import 'dotenv/config'
import mongoose from 'mongoose'
import { MONGO_URI, assertSafeMongoUri } from './config.js'
import { runSync } from './sync.js'

assertSafeMongoUri()

try {
    await mongoose.connect(MONGO_URI)
    console.log('[sync] One-shot ingest (CAOP / geoapi parishes)')
    const result = await runSync()
    if (result?.skipped) {
        console.error('[sync] Another sync is already running in this process')
        process.exitCode = 1
    }
} catch (err) {
    console.error('[sync] One-shot failed:', err.message)
    process.exitCode = 1
} finally {
    if (mongoose.connection.readyState) {
        await mongoose.disconnect()
    }
}

process.exit(process.exitCode || 0)
