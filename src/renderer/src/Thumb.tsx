import { useEffect, useState } from 'react'

const RASTER =
  /\.(jpe?g|png|gif|webp|bmp)$/i
const HEIC = /\.(heic|heif)$/i

export default function Thumb({
  path,
  focus = 'center',
  onOpen
}: {
  path: string
  focus?: 'contain' | 'center'
  onOpen: () => void
}): JSX.Element {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const isVideo = /\.(mp4|mov|m4v|avi|mkv|webm|3gp|mpg|mpeg|wmv|mts|m2ts)$/i.test(path)

  useEffect(() => {
    let alive = true
    setSrc(null)
    setFailed(false)
    if (isVideo) {
      setFailed(true)
      return
    }

    ;(async () => {
      try {
        // Wait for the real IPC result - do not mark "No preview" while queued
        const dataUrl = await window.dupeApi.thumbnailDataUrl(path, {
          width: 420,
          height: 320,
          focus
        })
        if (!alive) return
        if (dataUrl) {
          setSrc(dataUrl)
          return
        }

        // JPG/PNG/etc: show the file directly if decode/thumbnail failed
        if (RASTER.test(path)) {
          const local = await window.dupeApi.toLocalImageUrl(path)
          if (!alive) return
          if (local) {
            setSrc(local)
            return
          }
        }

        setFailed(true)
      } catch {
        if (!alive) return
        try {
          if (RASTER.test(path)) {
            const local = await window.dupeApi.toLocalImageUrl(path)
            if (alive && local) {
              setSrc(local)
              return
            }
          }
        } catch {
          /* ignore */
        }
        if (alive) setFailed(true)
      }
    })()

    return () => {
      alive = false
    }
  }, [path, focus, isVideo])

  const placeholder = isVideo
    ? 'VIDEO'
    : failed
      ? HEIC.test(path)
        ? 'HEIC - click Open'
        : 'No preview'
      : 'Loading…'

  return (
    <button type="button" className="thumb thumb-btn" onClick={onOpen} title="Open larger">
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          onError={() => {
            setSrc(null)
            setFailed(true)
          }}
        />
      ) : (
        <span>{placeholder}</span>
      )}
      <span className="thumb-hint">{isVideo ? 'Open' : 'Click to expand'}</span>
    </button>
  )
}
