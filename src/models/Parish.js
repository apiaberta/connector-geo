import mongoose from 'mongoose'

const parishSchema = new mongoose.Schema({
  name:              { type: String, required: true, index: true },
  name_norm:         { type: String, index: true },
  municipality:      { type: String, index: true },
  municipality_norm: { type: String, index: true },
  parish_key:        { type: String, index: true, unique: true, sparse: true },
  district:          { type: String, index: true },
  codigoine:         { type: String, index: true, sparse: true },
  municipality_code: { type: String, index: true },
  district_code:     { type: String, index: true },
  area_ha:           { type: Number },
  source:            { type: String },
  sync_id:           { type: String, index: true },
  synced_at:         { type: Date, default: Date.now }
})

export const Parish = mongoose.model('Parish', parishSchema)
