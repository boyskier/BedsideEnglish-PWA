// db/Repository.kt lives in src/data/Repository.ts (it owns IndexedDB, which domain files must not
// touch). This module re-exports it under the Kotlin package path so callers can write
// `import { Repository } from '@/domain/db/Repository'`, and exposes the pure companion
// `Repository.isPortableSettingKey` for domain code and golden adapters.
export {
  Repository, isPortableSettingKey, isSecretSettingKey, localIsoFormat, stateIn,
  type RepositoryOptions, type VoiceUsageCounts,
} from '@/data/Repository'
export type { Flow } from '@/data/AppDao'
