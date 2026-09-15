import type { DupeApi } from '../../preload/index'

declare global {
  interface Window {
    dupeApi: DupeApi
  }
}

export {}
