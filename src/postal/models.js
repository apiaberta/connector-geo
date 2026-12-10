import mongoose from 'mongoose'

const geoPoint = {
    type: { type: String, enum: ['Point'], default: 'Point' },
    coordinates: { type: [Number] }
}

const addressFields = {
    id: { type: String, required: true, unique: true, index: true },
    street: { type: String },
    street_norm: { type: String, index: true },
    house_number: { type: String },
    locality: { type: String },
    locality_norm: { type: String, index: true },
    postal_code: { type: String, index: true },
    cp4: { type: String, index: true },
    cp3: { type: String },
    parish_code: { type: String, index: true },
    parish_name: { type: String },
    municipality_code: { type: String, index: true },
    municipality_name: { type: String },
    district_code: { type: String, index: true },
    district_name: { type: String },
    location: geoPoint,
    source: { type: String, required: true, index: true },
    generation: { type: String, index: true },
    synced_at: { type: Date, default: Date.now }
}

const addressSchema = new mongoose.Schema(addressFields, { collection: 'addresses' })
addressSchema.index({ location: '2dsphere' })
addressSchema.index({ street_norm: 1, municipality_code: 1 })
addressSchema.index({ municipality_code: 1, parish_code: 1 })
addressSchema.index({ cp4: 1, street_norm: 1 })

const osmSchema = new mongoose.Schema({
    ...addressFields,
    osm_id: { type: String, index: true },
    osm_type: { type: String }
}, { collection: 'osm_addresses' })
osmSchema.index({ location: '2dsphere' })
osmSchema.index({ street_norm: 1, municipality_code: 1 })
osmSchema.index({ municipality_code: 1, parish_code: 1 })
osmSchema.index({ cp4: 1, street_norm: 1 })

const streetSchema = new mongoose.Schema({
    key: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true },
    name_norm: { type: String, index: true },
    locality: { type: String },
    municipality_code: { type: String, index: true },
    municipality_name: { type: String },
    parish_code: { type: String, index: true },
    parish_name: { type: String },
    district_code: { type: String, index: true },
    cp4: { type: String, index: true },
    address_count: { type: Number, default: 0 },
    sources: [{ type: String }],
    source: { type: String, index: true },
    generation: { type: String, index: true },
    synced_at: { type: Date, default: Date.now }
}, { collection: 'streets' })
streetSchema.index({ name_norm: 1, municipality_code: 1 })

const localitySchema = new mongoose.Schema({
    key: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true },
    name_norm: { type: String, index: true },
    municipality_code: { type: String, index: true },
    municipality_name: { type: String },
    parish_code: { type: String, index: true },
    district_code: { type: String, index: true },
    cp4: { type: String, index: true },
    address_count: { type: Number, default: 0 },
    sources: [{ type: String }],
    source: { type: String, index: true },
    generation: { type: String, index: true },
    synced_at: { type: Date, default: Date.now }
}, { collection: 'localities' })

const syncStateSchema = new mongoose.Schema({
    _id: { type: String },
    bnm_synced_at: { type: Date },
    osm_synced_at: { type: Date },
    bnm_attempt_at: { type: Date },
    osm_attempt_at: { type: Date },
    bnm_error: { type: String },
    osm_error: { type: String },
    bnm_addresses: { type: Number, default: 0 },
    osm_addresses: { type: Number, default: 0 },
    bnm_with_postcode: { type: Number, default: 0 },
    osm_with_postcode: { type: Number, default: 0 },
    streets: { type: Number, default: 0 },
    localities: { type: Number, default: 0 },
    bnm_has_postcode_field: { type: Boolean }
}, { collection: 'postal_sync_state' })

export const POSTAL_SYNC_ID = 'postal'

export const Address = mongoose.model('Address', addressSchema)
export const OsmAddress = mongoose.model('OsmAddress', osmSchema)
export const Street = mongoose.model('Street', streetSchema)
export const Locality = mongoose.model('Locality', localitySchema)
export const PostalSyncState = mongoose.model('PostalSyncState', syncStateSchema)
