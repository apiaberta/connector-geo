import { assertSafeMongoUri } from '../src/config.js'
import { haversineMeters } from '../src/postal/normalize.js'

process.env.NODE_ENV = process.env.NODE_ENV || 'test'
assertSafeMongoUri(process.env.MONGO_URI || 'mongodb://localhost:27017/apiaberta-geo-test')

function valueMatches(docVal, spec) {
    if (spec instanceof RegExp) return spec.test(String(docVal ?? ''))
    if (spec && typeof spec === 'object' && !Array.isArray(spec) && !(spec instanceof Date)) {
        if (spec.$regex != null) {
            return new RegExp(spec.$regex, spec.$options || '').test(String(docVal ?? ''))
        }
        if ('$ne' in spec) return docVal !== spec.$ne
        if ('$in' in spec) return spec.$in.includes(docVal)
    }
    return docVal === spec
}

function isNearFilter(spec) {
    return spec && typeof spec === 'object' && (spec.$near || spec.$nearSphere)
}

function matches(doc, filter) {
    if (!filter || Object.keys(filter).length === 0) return true
    if (Array.isArray(filter.$and)) {
        if (!filter.$and.every(sub => matches(doc, sub))) return false
    }
    if (Array.isArray(filter.$or)) {
        if (!filter.$or.some(sub => matches(doc, sub))) return false
    }
    for (const [key, spec] of Object.entries(filter)) {
        if (key === '$or' || key === '$and') continue
        if (key === 'location' && isNearFilter(spec)) continue
        if (!valueMatches(doc[key], spec)) return false
    }
    return true
}

function nearRows(rows, filter) {
    const near = filter?.location?.$near || filter?.location?.$nearSphere
    if (!near) return rows
    const coords = near.$geometry?.coordinates
    const max = near.$maxDistance
    if (!coords) return rows
    return rows
        .map(doc => {
            const c = doc.location?.coordinates
            const distance = c ? haversineMeters(coords[0], coords[1], c[0], c[1]) : Number.POSITIVE_INFINITY
            return { doc, distance }
        })
        .filter(row => max == null || row.distance <= max)
        .sort((a, b) => a.distance - b.distance)
        .map(row => row.doc)
}

function project(doc, projection) {
    if (!projection || Object.keys(projection).length === 0) {
        return { ...doc }
    }
    const values = Object.values(projection)
    const excluding = values.every(v => v === 0)
    if (excluding) {
        const out = { ...doc }
        for (const key of Object.keys(projection)) delete out[key]
        return out
    }
    const out = {}
    if (!('_id' in projection)) out._id = doc._id
    for (const [key, inc] of Object.entries(projection)) {
        if (inc) out[key] = doc[key]
    }
    return out
}

function query(rows, { one = false } = {}) {
    const state = { rows: [...rows] }
    const api = {
        sort(spec = {}) {
            const keys = Object.entries(spec)
            if (!keys.length) return api
            state.rows.sort((a, b) => {
                for (const [key, dir] of keys) {
                    const av = a[key]
                    const bv = b[key]
                    if (av < bv) return dir < 0 ? 1 : -1
                    if (av > bv) return dir < 0 ? -1 : 1
                }
                return 0
            })
            return api
        },
        skip(n) {
            state.rows = state.rows.slice(n)
            return api
        },
        limit(n) {
            state.rows = state.rows.slice(0, n)
            return api
        },
        select() { return api },
        lean() { return api },
        then(resolve, reject) {
            const value = one ? (state.rows[0] || null) : state.rows
            return Promise.resolve(value).then(resolve, reject)
        }
    }
    return api
}

export function createMemoryModel(docs = []) {
    let seq = 0
    const store = docs.map(d => ({ _id: d._id || d.id || `m${++seq}`, ...d }))
    const model = {
        store,
        projections: [],
        find(filter = {}, projection) {
            model.projections.push(projection)
            const rows = nearRows(
                store.filter(d => matches(d, filter)),
                filter
            ).map(d => project(d, projection))
            return query(rows)
        },
        findOne(filter = {}, projection) {
            model.projections.push(projection)
            const rows = nearRows(
                store.filter(d => matches(d, filter)),
                filter
            ).map(d => project(d, projection))
            return query(rows, { one: true })
        },
        countDocuments(filter = {}) {
            return Promise.resolve(store.filter(d => matches(d, filter)).length)
        },
        estimatedDocumentCount() {
            return Promise.resolve(store.length)
        },
        distinct(field) {
            return Promise.resolve([...new Set(store.map(d => d[field]).filter(v => v != null && v !== ''))])
        },
        async updateOne(filter, update, options = {}) {
            const hasInc = update && Object.prototype.hasOwnProperty.call(update, '$inc')
            const $set = update?.$set || (!hasInc ? (update || {}) : {})
            const $inc = update?.$inc || {}
            const apply = (doc) => {
                const next = { ...doc, ...$set }
                for (const [key, n] of Object.entries($inc)) {
                    next[key] = (Number(next[key]) || 0) + n
                }
                return next
            }
            const idx = store.findIndex(d => matches(d, filter))
            if (idx >= 0) {
                store[idx] = apply(store[idx])
                return { acknowledged: true, modifiedCount: 1, upsertedCount: 0 }
            }
            if (options.upsert) {
                store.push(apply({ ...filter }))
                return { acknowledged: true, modifiedCount: 0, upsertedCount: 1 }
            }
            return { acknowledged: true, modifiedCount: 0, upsertedCount: 0 }
        },
        async bulkWrite(ops) {
            for (const op of ops) {
                if (op.updateOne) {
                    await model.updateOne(op.updateOne.filter, op.updateOne.update, {
                        upsert: op.updateOne.upsert
                    })
                }
            }
            return { ok: 1 }
        },
        async deleteMany(filter = {}) {
            let deletedCount = 0
            for (let i = store.length - 1; i >= 0; i--) {
                if (matches(store[i], filter)) {
                    store.splice(i, 1)
                    deletedCount++
                }
            }
            return { deletedCount }
        }
    }
    return model
}

export function hugeGeoJSON(bytes = 80_000) {
    return {
        type: 'Feature',
        properties: { centros: { centroide: [-9.1, 38.7], centro: [-9.1, 38.7] }, Area_T_ha: 12 },
        geometry: {
            type: 'Polygon',
            coordinates: [[Array.from({ length: Math.ceil(bytes / 8) }, (_, i) => [i * 0.0001, i * 0.0001])]]
        }
    }
}
