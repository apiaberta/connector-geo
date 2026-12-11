# API Aberta — Geographic Data Connector

Microservice for Portuguese geographic data (municipalities, districts, parishes, postal codes) sourced from [geoapi.pt](https://geoapi.pt/) / CAOP.

Version **1.2.0** adds an open-data streets/addresses API (`/postal`) from INE BNM + OSM. Version **1.1.1** links each parish to its municipality and district (INE/DICOFRE). Version **1.1.0** was a memory-oriented release: GeoJSON stays in MongoDB, not in the Node process, and the daily ingest no longer collides with `connector-gtfs`.

## Features

- Administrative divisions (CAOP 2025 / DGT)
- Open-data streets and addresses (INE Base Nacional de Moradas + OSM Geofabrik)
- Postal codes (CTT, via geoapi.pt) on `/geo/postal/:code` — existing fields kept; `arruamentos` added and `ruas` filled from `partes` when present
- District / municipality / parish hierarchy

## Endpoints

The process also serves these under the `/geo` and `/postal` prefixes (the gateway strips `/v1` and keeps the rest). `/v1/postal/...` needs a matching `/postal` entry in the gateway (separate PR). Until that lands, the same routes are available as `/v1/geo/../` only for CAOP; postal routes live at `/postal/...` on the connector.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/health` | Root health (gateway polling). Includes `version`. |
| `GET` | `/geo/health` | Prefixed health. |
| `GET` | `/geo/meta` | Counts + `last_sync`. Does not load geometry. |
| `GET` | `/geo/districts` | List. **Omits `geojson` unless `?geojson=true`.** |
| `GET` | `/geo/districts/:id` | Lookup by `codigoine`. Includes `geojson` by default; pass `?geojson=false` to drop it. |
| `GET` | `/geo/municipalities` | Paged list (`page`, `limit`, `district`). Omits `geojson` unless `?geojson=true`. |
| `GET` | `/geo/municipalities/:slug` | Lookup. Includes `geojson` by default; `?geojson=false` drops it. |
| `GET` | `/geo/municipalities/:slug/parishes` | Parishes of one municipality (loads municipality `name` and `codigoine` only). |
| `GET` | `/geo/parishes` | Optional `?municipality=` filter (name, municipality code `0504`, or parish code `050411`). |
| `GET` | `/geo/postal/:code` | Postal lookup `XXXX-XXX`, proxied to geoapi.pt. Existing fields (`partes`, `pontos`, …) are unchanged. Adds `arruamentos` (`arteria`, optional `localidade`/`local`). When `partes` has street names, `ruas` is the deduplicated list of full names instead of abbreviated upstream strings. |
| `GET` | `/postal/health` | Prefixed health for the streets/addresses API. |
| `GET` | `/postal/meta` | Sources, counts, last sync, **partial CP7 coverage**. |
| `GET` | `/postal/search?q=` | Street/locality/CP text search. Filters: `municipality`, `parish`, `district`, `cp4`. `page`/`limit`. |
| `GET` | `/postal/autocomplete?q=` | Prefix suggestions (normalized, no accents), max 10. |
| `GET` | `/postal/reverse?lat=&lon=` | Nearest address (`radius` meters, default 50). Includes `distance_m`. |
| `GET` | `/postal/streets` | Streets by `municipality` / `parish` / `cp4`. |
| `GET` | `/postal/localities` | Localities by municipality. |
| `GET` | `/postal/parishes` | Parishes (CAOP), same filters as `/geo/parishes`, paged. |

Postal responses are English `snake_case`, omit polygons, and always include `sources`, `attribution` and `cp7_coverage: "partial"`.

Example `GET /postal/search?q=monsenhor&municipality=0504`:

```json
{
  "total": 1,
  "page": 1,
  "limit": 20,
  "pages": 1,
  "data": [
    {
      "id": "PTCONT.0504.0001",
      "street": "Avenida Monsenhor Santos Carreto",
      "house_number": "12",
      "locality": "FUNDÃO",
      "postal_code": "6230-292",
      "cp4": "6230",
      "parish": { "code": "050411", "name": "Fundão, Valverde, Donas, Aldeia de Joanes e Aldeia Nova do Cabo" },
      "municipality": { "code": "0504", "name": "Fundão" },
      "district": { "code": "05", "name": "Castelo Branco" },
      "location": { "lat": 40.13774, "lon": -7.5065 },
      "source": "INE-BNM"
    }
  ],
  "sources": ["INE-BNM", "OSM", "DGT-CAOP2025"],
  "cp7_coverage": "partial",
  "cp7_coverage_note": "CP7 is included only where INE BNM or OpenStreetMap provide a postcode. CTT data is not used in this phase.",
  "attribution": "Fonte: Direção-Geral do Território (DGT), CAOP 2025, CC BY 4.0. … Instituto Nacional de Estatística … © OpenStreetMap contributors (ODbL)."
}
```

List/lookup routes use Mongo projections so geometry is not read from WiredTiger unless the response actually needs it. Responses that include GeoJSON are **not** stored in the in-memory cache.

## Setup

```bash
npm install
cp .env.example .env
npm test
npm start
```

Tests (`npm test`) use in-memory stubs. They never connect to MongoDB. `NODE_ENV=test` / `dev` refuse a non-local `MONGO_URI`.

## Ingest

- **Cron:** `45 4 * * *` `Europe/Lisbon` (override with `SYNC_CRON` / `SYNC_TZ`). Moved off `03:30` so it does not run with `connector-gtfs`.
- **Incremental:** documents with `synced_at` newer than `SYNC_REFRESH_DAYS` (default 7) are skipped. CAOP polygons change rarely; this avoids re-parsing hundreds of KiB–MiB GeoJSON blobs every night.
- **Startup:** skipped when data is newer than `SYNC_STARTUP_MAX_AGE_HOURS` (default 24). Set `SYNC_ON_STARTUP=1` to force, `0` to never.
- **One-shot:** `npm run sync` connects, runs `runSync()`, disconnects and exits. Uses the existing `.env` (no extra variables). Does not start the HTTP server or wait for cron.
- **Full refresh:** `SYNC_FULL=1` (or `runSync({ full: true })`) refetches geometry.
- Districts are fetched **one at a time** from `/distrito/{name}`. The connector **never** calls `GET /distritos` or `GET /distritos/municipios` (~17 MiB JSON dumps). Names come from a CAOP catalog of 29 districts/islands plus rows already in Mongo.
- Municipalities: `GET /municipios` (name list, ~4 KiB) then `/municipio/{name}` with concurrency `SYNC_CONCURRENCY` (default 2). Upserts use `updateOne` (no `new: true` round-trip of the stored GeoJSON).
- Parishes: DGT CAOP 2025 OGC API (`/collections/freguesias/items?skipGeometry=true`, pages of 100, follows `rel=next` until `numberMatched`) then `GET /freguesias` from geoapi.pt (`"Parish (Municipality)"` strings, including nested names like `Cabouco (Lagoa (Açores))`). DGT names are stored as-is (parentheses are part of the parish name; the municipality is a separate field). Each parish has a stable `parish_key` (normalised name + municipality code, else normalised municipality name). Upsert is always by that key; INE/`codigoine` is an attribute looked up by name+municipality, never by name alone (homonyms such as Arcozelo in Barcelos vs Vila Nova de Gaia). Overlay DGT onto the geoapi.pt list by `parish_key`; unmatched CAOP rows are not added. After a **complete** geoapi fetch, rows not touched by this `sync_id` are deleted (legacy unlinked labels and duplicates). If geoapi fails or is empty, nothing is deleted. `bulkWrite` batches of `SYNC_PARISH_BATCH`.
- **Startup (CAOP):** if the newest `synced_at` (district / municipality / parish) is older than `SYNC_STARTUP_MAX_AGE_HOURS` (24), ingest runs on boot. Daily cron is `45 4 * * *` Europe/Lisbon. `/geo/meta` `last_sync` is the newest of those three (district geometry can stay 7 days; parishes refresh every run).
- **Postal / streets:** off by default (`POSTAL_INGEST_ENABLED=true` to arm). Monthly `POSTAL_SYNC_CRON` (`20 5 1 * *`). Streams INE BNM GML (INSPIRE ATOM; retries on 500, does not block OSM) and Geofabrik Portugal **PBF** (`europe/portugal/portugal-latest.osm.pbf`, ~411 MB). Download uses an idle timeout and HTTP Range resume (not a 120s total cap). OSM XML/PBF is parsed in two passes so building ways keep coordinates without buffering every node. Street/locality counts are recalculated per generation. Multi-word `/postal/search` filters every token in Mongo. If ingest is off, `/postal/*` returns empty lists and `/postal/meta` says there is no data.

## Disk / Mongo (production estimate)

| Dataset | Order of magnitude | BSON + indexes (estimate) |
| --- | --- | --- |
| INE BNM (Continente) | ~5–6 million addresses | **4–8 GB** |
| OSM Portugal `addr:*` | ~0.6–1 million | **0.5–1.5 GB** |
| Streets + localities rollups | few hundred thousand | **< 0.5 GB** |
| CAOP districts/municipalities/parishes | already present | ~0.1–0.5 GB with GeoJSON |

Plan **~8–12 GB** Mongo data files plus OSM/BNM download scratch under `POSTAL_TMP_DIR`. Confirm with DevOps before setting `POSTAL_INGEST_ENABLED=true`.

## Memory

Observed production peak before 1.1.0: **308 MiB** RSS vs `max_memory_restart` 300M, after a restart that immediately ran a full ingest.

| Change | Expected effect |
| --- | --- |
| Stop `GET /distritos` (~17 MiB parse of every district polygon at once) | Removes the largest ingest spike (~50–80 MiB of V8 objects from one `JSON.parse`) |
| One district / two municipalities in flight; `updateOne` without returning the doc | Peak GeoJSON in heap ≈ one Faro-sized blob (~2.4 MiB) instead of 29 + 5 concurrent municipalities |
| Skip fresh docs (7 days) and skip startup ingest when data is recent | Nightly/restart cost ≈ name lists + `{ slug, synced_at }` projections (KiB), not 72 MiB of stored geometry |
| Bounded cache (250 entries / 1 MiB / 64 KiB max value); never cache GeoJSON | Resident cache stays under ~1 MiB instead of holding `districts?geojson=true` (~22 MiB) or slug lookups (168 KiB × N) |
| List routes project `{ geojson: 0 }`; nested parishes select `{ name: 1 }` | List/meta traffic does not pull 168–776 KiB documents into the Node heap |
| `NODE_OPTIONS=--max-old-space-size=192` | Caps V8 old space under the 300M PM2 restart limit |

Steady-state RSS should sit with the other small connectors (tens of MiB), with ingest peaks well under 300 MiB.

## Indexes

**No index changes in 1.1.0.** Existing indexes (all created by the schemas, none added here):

- `districts.codigoine` unique
- `municipalities.codigoine`, `name`, `slug` unique, `district`
- `parishes.name`, `municipality`, `district`, unique sparse `parish_key` (normalised name + municipality), sparse `codigoine` (not unique — INE is an attribute), `municipality_code`, `district_code`, `sync_id`

A `synced_at` index was considered for the incremental skip and rejected: 29 districts and 308 municipalities fit in a `{ slug, synced_at }` projection without one.

**1.2.0 postal collections:** `addresses` and `osm_addresses` have `id` unique, `street_norm`, `locality_norm`, `postal_code`, `cp4`, `municipality_code`, `parish_code`, `2dsphere` on `location`, and `{ street_norm, municipality_code }`. `streets.name_norm` for autocomplete prefixes. OSM stays in its own collection (ODbL).

## Data Sources

- DGT CAOP 2025 (CC BY 4.0) — parishes with DICOFRE/`dtmnfr`, no geometry in ingest
- INE Base Nacional de Moradas (CC BY / HVD) — Continente addresses; INSPIRE GML. **CP7 is present in the documented schema** (`ad:postCode` / OSM import field `postcode`) but coverage is not the CTT file.
- OpenStreetMap Geofabrik Portugal extract (ODbL) — Açores/Madeira and complement; ~568k OSM objects with `addr:postcode`
- CAOP via geoapi.pt (islands and name list fallback)
- CTT postal codes (still proxied via geoapi.pt on `/geo/postal/:code` only)
- geoapi.pt

## License

MIT
