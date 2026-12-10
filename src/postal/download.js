import { createWriteStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'

function asReadable(body) {
    if (!body) return null
    if (typeof body[Symbol.asyncIterator] === 'function') return body
    if (typeof Readable.fromWeb === 'function' && body.getReader) {
        return Readable.fromWeb(body)
    }
    return body
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Download with Range resume. The abort timer resets on each chunk (idle
 * timeout), so a 430 MB file is not killed at 120s of total transfer time.
 */
export async function downloadWithResume(url, dest, {
    fetchImpl = fetch,
    inactivityMs = 30_000,
    maxAttempts = 5,
    headers = {},
    sleepFn = sleep
} = {}) {
    await mkdir(dirname(dest), { recursive: true })
    let size = 0
    try {
        size = (await stat(dest)).size
    } catch {
        size = 0
    }

    let last
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const ctrl = new AbortController()
        let idle
        const bump = () => {
            clearTimeout(idle)
            if (inactivityMs > 0) {
                idle = setTimeout(() => ctrl.abort(new Error('idle timeout')), inactivityMs)
            }
        }
        bump()
        try {
            const reqHeaders = { ...headers }
            if (size > 0) reqHeaders.Range = `bytes=${size}-`
            const res = await fetchImpl(url, { headers: reqHeaders, signal: ctrl.signal })
            if (size > 0 && res.status === 200) size = 0
            if (!res.ok && res.status !== 206) {
                const err = new Error(`HTTP ${res.status} for ${url}`)
                err.status = res.status
                throw err
            }
            const body = asReadable(res.body)
            const flags = size > 0 && res.status === 206 ? 'a' : 'w'
            if (flags === 'w') size = 0
            const out = createWriteStream(dest, { flags })
            try {
                for await (const chunk of body) {
                    bump()
                    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
                    if (!out.write(buf)) {
                        await new Promise((resolve, reject) => {
                            out.once('drain', resolve)
                            out.once('error', reject)
                        })
                    }
                    size += buf.length
                }
            } finally {
                out.end()
                await finished(out).catch(() => {})
            }
            clearTimeout(idle)
            return { path: dest, bytes: size }
        } catch (err) {
            clearTimeout(idle)
            last = err
            if (attempt === maxAttempts) throw err
            await sleepFn(200 * attempt)
        }
    }
    throw last
}
