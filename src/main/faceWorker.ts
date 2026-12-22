import { parentPort } from 'worker_threads'
import { loadFaceModel, type FaceModel } from './faceModel'

/** Runs face detection off the main thread. Messages: { id, width, height, data } -> { id, faces | error } */
let model: Promise<FaceModel> | null = null

parentPort?.on('message', async (msg: { id: number; width: number; height: number; data: ArrayBuffer }) => {
  try {
    if (!model) model = loadFaceModel()
    const m = await model
    const faces = await m.detect({ data: Buffer.from(msg.data), width: msg.width, height: msg.height })
    parentPort?.postMessage({
      id: msg.id,
      faces: faces.map((f) => ({ box: f.box, score: f.score, desc: Array.from(f.desc) }))
    })
  } catch (error) {
    if (model) {
      // keep the model if it loaded; only report this photo
    }
    parentPort?.postMessage({ id: msg.id, error: error instanceof Error ? error.message : String(error) })
  }
})
