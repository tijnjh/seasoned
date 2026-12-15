import type { ShowHistory, WatchHistory } from '../../../src/lib/watch-history'
import { parseShowHistory } from '../../../src/lib/watch-history'
import { tmdb } from './tmdb'

interface DriveFile {
  id?: string
  name?: string
  appProperties?: Record<string, string>
}

const driveApi = 'https://www.googleapis.com/drive/v3'
const driveUploadApi = 'https://www.googleapis.com/upload/drive/v3'

async function driveFetch(accessToken: string, url: string, init: RequestInit = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...init.headers,
    },
  })
  if (!response.ok)
    throw new Error(`Google Drive request failed (${response.status}): ${await response.text()}`)
  return response
}

// Serializes account writes within one server process, including imports.
// Multi-instance deployments need a shared account-scoped lock.
const writes = new Map<string, Promise<unknown>>()
export async function withHistoryLock<T>(userId: string, action: () => Promise<T>): Promise<T> {
  const previous = writes.get(userId) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(action)
  writes.set(userId, current)
  try {
    return await current
  }
  finally {
    if (writes.get(userId) === current)
      writes.delete(userId)
  }
}

export async function listAppDataFiles(accessToken: string, q: string) {
  const files: DriveFile[] = []
  let pageToken: string | undefined
  do {
    const params = new URLSearchParams({
      spaces: 'appDataFolder',
      q: `trashed = false and (${q})`,
      fields: 'nextPageToken,files(id,name,appProperties)',
      pageSize: '1000',
    })
    if (pageToken)
      params.set('pageToken', pageToken)
    const response = await driveFetch(accessToken, `${driveApi}/files?${params}`)
    const result = await response.json() as { files?: DriveFile[], nextPageToken?: string }
    files.push(...result.files ?? [])
    pageToken = result.nextPageToken ?? undefined
  } while (pageToken)
  return files
}

async function uploadShowFile(accessToken: string, fileId: string | undefined, metadata: Record<string, unknown>, body: string) {
  const boundary = `seasoned-${crypto.randomUUID()}`
  const multipart = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: application/json',
    '',
    body,
    `--${boundary}--`,
    '',
  ].join('\r\n')
  const url = fileId
    ? `${driveUploadApi}/files/${encodeURIComponent(fileId)}?uploadType=multipart&fields=id`
    : `${driveUploadApi}/files?uploadType=multipart&fields=id`
  const response = await driveFetch(accessToken, url, {
    method: fileId ? 'PATCH' : 'POST',
    headers: { 'content-type': `multipart/related; boundary=${boundary}` },
    body: multipart,
  })
  return await response.json() as DriveFile
}

export function createGoogleDriveAppDataStore(accessToken: string, userId: string) {
  const showFiles = new Map<number, DriveFile | undefined>()
  async function findShow(tvShowId: number) {
    if (showFiles.has(tvShowId))
      return showFiles.get(tvShowId)
    const files = await listAppDataFiles(accessToken, `name = 'show-${tvShowId}.json'`)
    if (files.length > 1)
      throw new Error(`Multiple history files found for show ${tvShowId}.`)
    showFiles.set(tvShowId, files[0])
    return files[0]
  }

  async function readShow(tvShowId: number): Promise<ShowHistory> {
    const file = await findShow(tvShowId)
    if (!file)
      return { version: 2, seasons: {} }
    const response = await driveFetch(accessToken, `${driveApi}/files/${encodeURIComponent(file.id!)}?alt=media`)
    // Invalid data is an error, never an empty history that a later save can overwrite.
    return parseShowHistory(await response.json())
  }

  async function writeShow(tvShowId: number, value: ShowHistory) {
    const show = parseShowHistory(value)
    const file = await findShow(tvShowId)
    const details = await tmdb.tvShows.details(tvShowId)
    const specials = new Set(details.seasons.filter(s => s.season_number === 0).map(s => String(s.id)))
    const count = Object.entries(show.seasons).reduce((sum, [id, episodes]) => sum + (specials.has(id) ? 0 : episodes.length), 0)
    const total = Object.values(show.seasons).reduce((sum, episodes) => sum + episodes.length, 0)
    const metadata = { appProperties: { kind: 'seasoned-show-v2', tvShowId: String(tvShowId), watchedCount: String(count), totalCount: String(total) } }
    if (file) {
      await uploadShowFile(accessToken, file.id!, metadata, JSON.stringify(show))
    }
    else {
      const result = await uploadShowFile(accessToken, undefined, { ...metadata, name: `show-${tvShowId}.json`, parents: ['appDataFolder'] }, JSON.stringify(show))
      showFiles.set(tvShowId, { id: result.id })
    }
  }

  async function listShows() {
    const files = await listAppDataFiles(accessToken, 'appProperties has { key=\'kind\' and value=\'seasoned-show-v2\' }')
    return files.map(file => ({
      tvShowId: Number(file.appProperties!.tvShowId),
      watchedCount: Number(file.appProperties!.watchedCount),
      totalCount: Number(file.appProperties!.totalCount),
    }))
  }

  async function updateShow(tvShowId: number, update: (show: ShowHistory) => void) {
    return withHistoryLock(userId, async () => {
      showFiles.delete(tvShowId)
      const show = await readShow(tvShowId)
      update(show)
      await writeShow(tvShowId, show)
      return show
    })
  }

  async function read(): Promise<WatchHistory> {
    const shows: WatchHistory['shows'] = {}
    for (const { tvShowId } of await listShows())
      shows[tvShowId] = await readShow(tvShowId)
    return { version: 2, shows }
  }

  async function write(history: WatchHistory) {
    return withHistoryLock(userId, async () => {
      const existing = await listShows()
      for (const [id, show] of Object.entries(history.shows))
        await writeShow(Number(id), show)
      for (const { tvShowId } of existing) {
        if (!history.shows[tvShowId])
          await writeShow(tvShowId, { version: 2, seasons: {} })
      }
    })
  }

  return { readShow, writeShow, updateShow, listShows, read, write }
}
