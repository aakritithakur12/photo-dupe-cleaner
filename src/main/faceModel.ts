import path from 'path'
import type { DecodedImage } from './photoSearch'

/**
 * Face detection + "face fingerprints" (128 numbers per face; the same person
 * gives similar numbers) using face-api (TensorFlow.js on WebAssembly). The
 * models ship inside the npm package, so nothing is downloaded and no photo
 * ever leaves the computer.
 *
 * Runs inside a worker thread (faceWorker.ts) so the app stays responsive.
 */

export const FACE_MODEL_ID = 'faceapi-tiny416-v1'
/** Faces smaller than this (in the ~800 px decoded photo) are too blurry to recognise. */
export const MIN_FACE_PX = 36

export interface DetectedFace {
  /** x, y, width, height as fractions of the photo (0-1), photo the right way up */
  box: [number, number, number, number]
  score: number
  desc: Float32Array
}

export interface FaceModel {
  detect(img: DecodedImage): Promise<DetectedFace[]>
}

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
export async function loadFaceModel(): Promise<FaceModel> {
  const tf = require('@tensorflow/tfjs') as any
  const wasm = require('@tensorflow/tfjs-backend-wasm') as any
  const faceapi = require('@vladmandic/face-api/dist/face-api.node-wasm.js') as any
  const wasmDir = path.join(path.dirname(require.resolve('@tensorflow/tfjs-backend-wasm/package.json')), 'dist')
  const modelDir = path.join(path.dirname(require.resolve('@vladmandic/face-api/package.json')), 'model')
  wasm.setWasmPaths(wasmDir + path.sep)
  await tf.setBackend('wasm')
  await tf.ready()
  await faceapi.nets.tinyFaceDetector.loadFromDisk(modelDir)
  await faceapi.nets.faceLandmark68TinyNet.loadFromDisk(modelDir)
  await faceapi.nets.faceRecognitionNet.loadFromDisk(modelDir)
  const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 })

  return {
    async detect(img: DecodedImage): Promise<DetectedFace[]> {
      const input = tf.tensor3d(new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength), [img.height, img.width, 3], 'int32')
      try {
        const results = await faceapi
          .detectAllFaces(input, options)
          .withFaceLandmarks(true)
          .withFaceDescriptors()
        const out: DetectedFace[] = []
        for (const r of results) {
          const b = r.detection.box
          if (Math.min(b.width, b.height) < MIN_FACE_PX) continue
          const x = Math.max(0, b.x)
          const y = Math.max(0, b.y)
          out.push({
            box: [
              x / img.width,
              y / img.height,
              Math.min(b.width, img.width - x) / img.width,
              Math.min(b.height, img.height - y) / img.height
            ],
            score: r.detection.score,
            desc: Float32Array.from(r.descriptor)
          })
        }
        return out
      } finally {
        input.dispose()
      }
    }
  }
}
