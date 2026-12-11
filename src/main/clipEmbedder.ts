import path from 'path'
import { app } from 'electron'
import type { PhotoSearchProgress } from '../shared/types'
import type { DecodedImage, Embedder } from './photoSearch'

const MODEL_ID = 'Xenova/clip-vit-base-patch32'

let loading: Promise<Embedder> | null = null
let listener: ((p: PhotoSearchProgress) => void) | null = null

/**
 * On-device CLIP (same model family the Organize categories use), split into
 * its image and text halves so photos can be fingerprinted once and searched
 * with any words afterwards. Downloads ~150 MB on first use, then loads from
 * the app's data folder.
 */
export function loadClipEmbedder(onProgress: (p: PhotoSearchProgress) => void): Promise<Embedder> {
  listener = onProgress
  if (!loading) {
    loading = load().catch((error) => {
      loading = null
      const msg = error instanceof Error ? error.message : String(error)
      throw new Error(
        /fetch|network|ENOTFOUND|ECONN|getaddrinfo|ETIMEDOUT/i.test(msg)
          ? 'Could not download the search model. Check your internet connection and try again - it is only needed the first time.'
          : `Could not load the search model: ${msg}`
      )
    })
  }
  return loading
}

async function load(): Promise<Embedder> {
  const t = await import('@xenova/transformers')
  // Keep models in the user's app data (the install folder is read-only once packaged)
  t.env.cacheDir = path.join(app.getPath('userData'), 'models')

  const fileProgress = new Map<string, { loaded: number; total: number }>()
  let lastPct = -1
  const progress_callback = (p: {
    status: string
    file?: string
    loaded?: number
    total?: number
  }): void => {
    if (p.status !== 'progress' || !p.file || !p.total) return
    fileProgress.set(p.file, { loaded: p.loaded ?? 0, total: p.total })
    let loaded = 0
    let total = 0
    for (const f of fileProgress.values()) {
      loaded += f.loaded
      total += f.total
    }
    const pct = Math.floor((loaded / Math.max(1, total)) * 100)
    if (pct === lastPct) return
    lastPct = pct
    listener?.({
      phase: 'model',
      done: loaded,
      total,
      message: `Downloading the search model (one time only)… ${pct}%`
    })
  }

  listener?.({ phase: 'model', done: 0, total: 0, message: 'Loading the search model…' })
  // Each loader gets its own options object: the CLIP model loaders write the
  // ONNX file name into it, so sharing one made the text half load the
  // image model ("Missing the following inputs: pixel_values").
  const opts = (extra: Record<string, string> = {}): Record<string, unknown> => ({
    progress_callback,
    quantized: true,
    ...extra
  })
  const [processor, tokenizer, visionModel, textModel] = await Promise.all([
    t.AutoProcessor.from_pretrained(MODEL_ID, opts()),
    t.AutoTokenizer.from_pretrained(MODEL_ID, opts()),
    t.CLIPVisionModelWithProjection.from_pretrained(MODEL_ID, opts({ model_file_name: 'vision_model' })),
    t.CLIPTextModelWithProjection.from_pretrained(MODEL_ID, opts({ model_file_name: 'text_model' }))
  ])

  const split = (data: Float32Array, rows: number): Float32Array[] => {
    const dim = data.length / rows
    return Array.from({ length: rows }, (_, i) => data.slice(i * dim, (i + 1) * dim))
  }

  return {
    modelId: `${MODEL_ID}#q`,
    dim: 512,
    async embedImages(images: DecodedImage[]): Promise<Float32Array[]> {
      const raws = images.map(
        (img) =>
          new t.RawImage(
            new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.byteLength),
            img.width,
            img.height,
            3
          )
      )
      const inputs = await processor(raws)
      const { image_embeds } = await visionModel(inputs)
      return split(image_embeds.data as Float32Array, images.length)
    },
    async embedTexts(texts: string[]): Promise<Float32Array[]> {
      const inputs = tokenizer(texts, { padding: true, truncation: true })
      const { text_embeds } = await textModel(inputs)
      return split(text_embeds.data as Float32Array, texts.length)
    }
  }
}
