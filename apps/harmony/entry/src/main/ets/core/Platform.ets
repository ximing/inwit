import { rcp } from '@kit.RemoteCommunicationKit'
import { eraseSession, savedSession, storeSession } from './Vault'
import { API_BASE, Reply, installTransport, setSession } from './Client'
import { User } from '../generated/models'
import { getMe } from '../generated/api'
import { authenticate } from './Account'

export async function clearSession(): Promise<void> {
  await eraseSession()
  setSession('')
}

async function send(path: string, method: string, body: string | undefined, token: string, cookie: string): Promise<Reply> {
  const headers: rcp.RequestHeaders = { 'Accept': 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (cookie) {
    headers['Cookie'] = cookie
  } else if (token) {
    headers['Authorization'] = 'Bearer ' + token
  }
  let session: rcp.Session | undefined
  try {
    const request = new rcp.Request(API_BASE + path, method, headers, body)
    request.configuration = {
      transfer: { autoRedirect: false, timeout: { connectMs: 12000, transferMs: 45000 } },
      processing: { validateResponse: (_response: rcp.Response): boolean => true }
    }
    session = rcp.createSession()
    const response = await session.fetch(request)
    return { status: response.statusCode, body: response.body ? (response.toString() ?? '') : '' }
  } catch {
    throw new Error('暂时连不上 Inwit，请检查网络后重试')
  } finally {
    session?.close()
  }
}

export async function restoreAccount(): Promise<User | null> {
  const value = await savedSession()
  if (!value) return null
  setSession(value)
  return await getMe()
}

export function connect(expired: () => void): void {
  installTransport(send, expired)
}

export async function signIn(mode: string, username: string, secret: string): Promise<User> {
  return await authenticate(mode, username, secret, storeSession)
}
