import path from 'path'

export type ScreenshotApp =
  | 'Instagram'
  | 'TikTok'
  | 'Notes'
  | 'Messages'
  | 'WhatsApp'
  | 'Snapchat'
  | 'YouTube'
  | 'Twitter'
  | 'Facebook'
  | 'Reddit'
  | 'Discord'
  | 'Browser'
  | 'Meme'
  | 'Saved'
  | 'Other'

export interface ScreenshotInfo {
  isScreenshot: boolean
  app: ScreenshotApp
  reason: string
}

/** Root folder for screenshots, memes, quotes, and other “maybe don’t keep” saves. */
export const REVIEW_LATER_ROOT = 'Review later'

const SCREENSHOT_NAME =
  /\b(screenshot|screen[\s_-]*shot|screen[\s_-]*capture|screencap|screen[\s_-]*recording|screenrecording|capture|snipping|snipaste|cleanshot|lightshot)\b/i

const ANDROID_SHOT = /^screenshot[_-]\d{8}/i
const IOS_SHOT = /^screenshot\s+\d{4}/i
const WIN_SHOT = /^screenshot\s*\(/i

/** Memes, comics, quote cards, social saves - often not “real” trip photos. */
const EPHEMERAL_NAME =
  /\b(meme|memes|webcomic|comic|comics|shitpost|motivational|inspirational|quote|quotes|infographic|tweet|tumblr|reddit|pinterest)\b/i

const EPHEMERAL_FOLDER =
  /(?:^|[\\/])(screenshots?|memes?|funny|saved|saves|downloads?|reddit|tumblr|pinterest|twitter|instagram.?saves?|ig.?saves?)(?:[\\/]|$)/i

/** Instagram / export style UUID filenames */
const UUID_IMAGE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpe?g|png|webp|heic)$/i

const WHATSAPP_IMG = /^IMG-\d{8}-WA\d+/i
const TELEGRAM_IMG = /^photo_\d{4}-\d{2}-\d{2}/i

/** Common phone screenshot pixel sizes (w×h and h×w). */
const PHONE_SHOT_PIXELS = new Set([
  '1170x2532',
  '2532x1170',
  '1284x2778',
  '2778x1284',
  '1179x2556',
  '2556x1179',
  '1290x2796',
  '2796x1290',
  '1125x2436',
  '2436x1125',
  '1242x2688',
  '2688x1242',
  '828x1792',
  '1792x828',
  '750x1334',
  '1334x750',
  '1080x2400',
  '2400x1080',
  '1080x2340',
  '2340x1080',
  '1080x1920',
  '1920x1080',
  '1440x3200',
  '3200x1440',
  '1220x2712',
  '2712x1220'
])

const APP_RULES: Array<{ app: ScreenshotApp; match: RegExp }> = [
  { app: 'Instagram', match: /instagram|insta|(^|[_\W])ig([_\W]|$)/i },
  { app: 'TikTok', match: /tiktok|tik[\s_-]*tok|douyin/i },
  { app: 'Notes', match: /notes?|notability|goodnotes|apple[\s_-]*notes/i },
  { app: 'Messages', match: /imessage|messages?|(^|[_\W])sms([_\W]|$)|text[\s_-]*message/i },
  { app: 'WhatsApp', match: /whatsapp|wa[\s_-]*status/i },
  { app: 'Snapchat', match: /snapchat|(^|[_\W])snap([_\W]|$)/i },
  { app: 'YouTube', match: /youtube|(^|[_\W])yt([_\W]|$)/i },
  { app: 'Twitter', match: /twitter|\bx\.com\b|tweet/i },
  { app: 'Facebook', match: /facebook|(^|[_\W])fb([_\W]|$)|messenger/i },
  { app: 'Reddit', match: /reddit/i },
  { app: 'Discord', match: /discord/i },
  { app: 'Browser', match: /safari|chrome|firefox|edge|browser/i },
  { app: 'Meme', match: /\b(meme|memes|webcomic|comic|shitpost)\b/i }
]

function detectApp(haystack: string): ScreenshotApp {
  for (const rule of APP_RULES) {
    if (rule.match.test(haystack)) return rule.app
  }
  return 'Other'
}

function looksLikePhoneScreenshotPixels(width?: number | null, height?: number | null): boolean {
  if (!width || !height || width < 400 || height < 400) return false
  return PHONE_SHOT_PIXELS.has(`${width}x${height}`)
}

/**
 * Detect screenshots, memes, quote cards, and other saves that usually don’t belong
 * in trip folders - they go under “Review later”.
 */
export function detectScreenshot(
  filePath: string,
  extras?: { software?: string | null; width?: number | null; height?: number | null }
): ScreenshotInfo {
  const fileName = path.basename(filePath)
  const haystack = `${filePath} ${extras?.software ?? ''}`

  const inReviewFolder =
    /(?:^|[\\/])(screenshots?|review\s*later|maybe\s*delete|memes?)(?:[\\/]|$)/i.test(filePath)
  const nameShot =
    SCREENSHOT_NAME.test(fileName) ||
    ANDROID_SHOT.test(fileName) ||
    IOS_SHOT.test(fileName) ||
    WIN_SHOT.test(fileName) ||
    SCREENSHOT_NAME.test(path.dirname(filePath))

  const nameEphemeral = EPHEMERAL_NAME.test(fileName) || EPHEMERAL_NAME.test(haystack)
  const folderEphemeral = EPHEMERAL_FOLDER.test(filePath)
  const uuidSave = UUID_IMAGE.test(fileName)
  const chatSave = WHATSAPP_IMG.test(fileName) || TELEGRAM_IMG.test(fileName)
  const softwareHit = extras?.software
    ? /\b(screenshot|screen.?capture|snipping)\b/i.test(extras.software)
    : false
  const pixelShot = looksLikePhoneScreenshotPixels(extras?.width, extras?.height)

  if (
    !inReviewFolder &&
    !nameShot &&
    !nameEphemeral &&
    !folderEphemeral &&
    !uuidSave &&
    !chatSave &&
    !softwareHit &&
    !pixelShot
  ) {
    return { isScreenshot: false, app: 'Other', reason: '' }
  }

  let app = detectApp(haystack)
  if (app === 'Other' && (nameEphemeral || folderEphemeral)) app = 'Meme'
  if (app === 'Other' && (uuidSave || chatSave)) app = 'Saved'

  let reason = 'Looks like a save to review'
  if (inReviewFolder) reason = 'Already under a review / screenshots folder'
  else if (nameShot) reason = 'Filename looks like a screenshot'
  else if (softwareHit) reason = 'Metadata suggests screenshot'
  else if (nameEphemeral) reason = 'Filename looks like a meme, comic, or quote'
  else if (folderEphemeral) reason = 'Folder name suggests saves / memes / downloads'
  else if (uuidSave || chatSave) reason = 'Looks like a social or chat save'
  else if (pixelShot) reason = 'Phone screenshot / story size'

  return { isScreenshot: true, app, reason }
}

export function screenshotRelativeDir(
  app: ScreenshotApp,
  takenAt: Date | null,
  dateGranularity: 'year' | 'month' | 'day',
  layout: 'year' | 'app-year' = 'year'
): string {
  const unknownDate = 'Unknown date'
  let datePart = unknownDate
  if (takenAt) {
    const y = String(takenAt.getFullYear())
    const m = String(takenAt.getMonth() + 1).padStart(2, '0')
    const d = String(takenAt.getDate()).padStart(2, '0')
    const monthName = takenAt.toLocaleString('en-US', { month: 'long' })
    if (dateGranularity === 'day') datePart = path.join(y, `${y}-${m}-${d}`)
    else if (dateGranularity === 'month') datePart = path.join(y, `${y}-${m} ${monthName}`)
    else datePart = y
  }
  if (layout === 'year') return path.join(REVIEW_LATER_ROOT, datePart)
  return path.join(REVIEW_LATER_ROOT, app, datePart)
}
