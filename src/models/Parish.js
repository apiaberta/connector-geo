import mongoose from 'mongoose'

const parishSchema = new mongoose.Schema({
  name:              { type: String, required: true, index: true },
  municipality:      { type: String, index: true },
  district:          { type: String, index: true },
  codigoine:         { type: String, index: true, sparse: true, unique: true },
  municipality_code: { type: String, index: true },
  district_code:     { type: String, index: true },
  area_ha:           { type: Number },
  source:            { type: String },
  synced_at:         { type: Date, default: Date.now }
})

parishSchema.index({ name: 1, municipality: 1 }, { unique: true })

export const Parish = mongoose.model('Parish', parishSchema)
