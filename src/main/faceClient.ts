import { Worker } from 'worker_threads'
import type { DecodedImage } from './photoSearch'
import type { FaceDetector, StoredFace } from './faces'
import { FACE_MODEL_ID } from './faceModel'
import type { FaceBox } from '../shared/types'

type Reply = { id: number; faces?: Array<{ box: FaceBox; score: number; desc: number[] }>; error?: string }

/** Face detection in a worker thread, so heavy maths never freezes the app. */
export function startFaceWorker(workerPath: string): Promise<FaceDetector> {
  const worker = new Worker(workerPath)
  worker.unref()
  let nextId = 1
  const waiting = new Map<number, { resolve: (f: StoredFace[]) => void; reject: (e: Error) => void }>()
  let dead: Error | null = null

  worker.on('message', (r: Reply) => {
    const w = waiting.get(r.id)
    if (!w) return
    waiting.delete(r.id)
    if (r.error) w.reject(new Error(r.error))
    else w.resolve((r.faces ?? []).map((f) => ({ box: f.box, score: f.score, desc: Float32Array.from(f.desc) })))
  })
  const fail = (e: Error): void => {
    dead = e
    for (const w of waiting.values()) w.reject(e)
    waiting.clear()
  }
  worker.on('error', fail)
  worker.on('exit', (code) => fail(new Error(`face worker stopped (${code})`)))

  const detector: FaceDetector = {
    modelId: FACE_MODEL_ID,
    detect(img: DecodedImage): Promise<StoredFace[]> {
      if (dead) return Promise.reject(dead)
      const id = nextId++
      // Copy into a transferable buffer (Sharp's may be shared)
      const data = new Uint8Array(img.data.byteLength)
      data.set(img.data)
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject })
        worker.postMessage({ id, width: img.width, height: img.height, data: data.buffer }, [data.buffer])
      })
    }
  }
  // Load the model now so problems show up straight away, not on the first photo
  const warmup: DecodedImage = { data: Buffer.alloc(64 * 64 * 3, 128), width: 64, height: 64 }
  return detector.detect(warmup).then(() => detector)
}
