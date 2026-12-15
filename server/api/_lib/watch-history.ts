import type { EventHandlerRequest, H3Event } from 'nitro/h3'
import { auth } from './auth'
import { createGoogleDriveAppDataStore } from './google-drive-app-data'

export async function getWatchHistoryStore(event: H3Event<EventHandlerRequest>) {
  const headers = Object.fromEntries(event.req.headers.entries())

  const session = await auth.api.getSession({
    headers,
  })

  if (!session) {
    return
  }

  const tokenResult = await auth.api.getAccessToken({
    body: { useAccountCookie: true },
    headers,
    returnHeaders: true,
  })

  const setCookieHeaders = tokenResult.headers.getSetCookie()

  if (setCookieHeaders.length > 0) {
    setCookieHeaders.forEach(cookie => event.res.headers.append('set-cookie', cookie))
  }

  return createGoogleDriveAppDataStore(tokenResult.response.accessToken, session.user.id)
}
