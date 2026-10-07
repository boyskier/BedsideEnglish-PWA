// Port of the Android build task `generateCaseCatalog` (app/build.gradle.kts:316-420): the compact
// `case_catalog.json` asset the Practice tab browses instead of opening 1,000+ full case files.
// Android generates it at build time from data/cases; the PWA generates the same rows from the
// byte-identical public/content/cases copy — at build time (scripts/caseCatalogPlugin.ts) and, if
// that file is missing, at runtime from the asset listing. Pure: no fs, no fetch.
//
// Groovy JsonSlurper semantics kept: unparseable/non-object files are skipped; `x?.toString()` of a
// list prints `[a, b]`, of a map `[k:v]`. Known gap: JSON.parse cannot tell `5.0` from `5` (Groovy
// prints BigDecimal `5.0`); no shipped catalog field uses a fractional number.

export const CASE_CATALOG_ASSET = 'case_catalog.json'

/** build.gradle.kts:321 `includedGroups`. */
export const CASE_CATALOG_GROUPS: ReadonlySet<string> = new Set([
  'gi', 'cardio', 'neuro', 'pulm', 'endo', 'nephro', 'hemato', 'rheum',
  'id', 'allergy', 'gs', 'ortho', 'ns', 'cs', 'ps', 'urology', 'obgyn',
  'peds', 'psych', 'derm', 'opht', 'ent', 'em', 'pmr', 'fm', 'follow_up',
  'drills', 'chart_drills', 'team_communication', 'foundations', 'teachback',
  'nursing',
])

const COPIED_KEYS = [
  'difficulty', 'patient_name', 'chief_complaint', 'hpi_details', 'scenario_name', 'setup',
  'visit_title', 'follow_up_reason', 'follow_up_type', 'communication_task', 'nursing_task',
  'counterpart', 'station_minutes', 'urgency', 'age', 'gender',
] as const

type Json = null | boolean | number | string | Json[] | { [k: string]: Json }

const isMap = (v: unknown): v is { [k: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Groovy `toString()` of a JsonSlurper value. */
function groovyToString(v: Json): string {
  if (v === null) return 'null'
  if (Array.isArray(v)) return '[' + v.map(groovyToString).join(', ') + ']'
  if (isMap(v)) return '[' + Object.entries(v).map(([k, x]) => `${k}:${groovyToString(x)}`).join(', ') + ']'
  return String(v)
}

/** Kotlin `isBlank()` (Char.isWhitespace). */
const isBlank = (s: string): boolean => s.trim().length === 0

export interface CaseSourceFile {
  /** Path relative to the `cases/` directory, e.g. `cardio/cardio_001.json`. */
  relative: string
  text: string
}

/** One catalog row for one case file, or null when the file is excluded or unparseable. */
export function caseCatalogEntry(file: CaseSourceFile): Record<string, string> | null {
  const relative = file.relative.split('\\').join('/')
  const group = relative.includes('/') ? relative.slice(0, relative.indexOf('/')) : relative
  if (!CASE_CATALOG_GROUPS.has(group)) return null
  if (!/\.json$/i.test(relative)) return null
  let json: Json
  try {
    json = JSON.parse(file.text) as Json
  } catch {
    return null
  }
  if (!isMap(json)) return null
  const name = relative.slice(relative.lastIndexOf('/') + 1)
  const nameWithoutExtension = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name
  const rawId = json['id']
  const entry: Record<string, string> = {
    asset_path: `cases/${relative}`,
    group,
    id: rawId !== undefined && rawId !== null ? groovyToString(rawId) : group === 'follow_up' ? nameWithoutExtension : name,
  }
  for (const key of COPIED_KEYS) {
    if (Object.prototype.hasOwnProperty.call(json, key)) {
      const v = json[key]
      entry[key] = v === null ? '' : groovyToString(v)
    }
  }
  const pathways = json['nursing_pathways']
  if (Array.isArray(pathways)) entry['nursing_pathways'] = pathways.map(groovyToString).join(',')

  const teamBrief = json['team_brief']
  if (isMap(teamBrief)) {
    const text = (k: string) => (teamBrief[k] == null ? '' : groovyToString(teamBrief[k]))
    entry['team_title'] = text('title')
    entry['team_case_type'] = text('case_type')
    entry['team_description'] = [text('patient').trim(), text('situation').trim()].filter((it) => it.length > 0).join(' — ')
  }

  const teaching = isMap(json['teaching']) ? json['teaching'] : null
  const clinicalKnowledge = isMap(json['clinical_knowledge']) ? json['clinical_knowledge'] : null
  const diagnosis = teaching?.['diagnosis'] != null ? groovyToString(teaching['diagnosis']) : ''
  if (!isBlank(diagnosis)) entry['diagnosis'] = diagnosis

  const searchParts: string[] = []
  const addSearchValue = (value: Json | undefined): void => {
    if (value === undefined || value === null) return
    if (Array.isArray(value)) { value.forEach(addSearchValue); return }
    const s = groovyToString(value).trim()
    if (s.length > 0) searchParts.push(s)
  }
  addSearchValue(diagnosis)
  addSearchValue(teaching?.['differentials'])
  addSearchValue(clinicalKnowledge?.['topic'])
  addSearchValue(json['learning_objectives'])
  addSearchValue(json['ideas'])
  addSearchValue(json['chief_complaint'])
  addSearchValue(json['hpi_details'])
  if (searchParts.length > 0) entry['search_text'] = [...new Set(searchParts)].join('\n')
  return entry
}

/** The whole catalog, sorted by `asset_path` (Kotlin String order = UTF-16 code units). */
export function buildCaseCatalog(files: Iterable<CaseSourceFile>): Record<string, string>[] {
  const rows: Record<string, string>[] = []
  for (const f of files) {
    const row = caseCatalogEntry(f)
    if (row) rows.push(row)
  }
  return rows.sort((a, b) => (a.asset_path < b.asset_path ? -1 : a.asset_path > b.asset_path ? 1 : 0))
}

/** The asset text (`JsonOutput.toJson(entries)`). */
export function buildCaseCatalogJson(files: Iterable<CaseSourceFile>): string {
  return JSON.stringify(buildCaseCatalog(files))
}
