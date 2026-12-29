import { beginOidc, setSession } from './Client.js';
import { createAccessToken, getMe, listAccessTokens, loginUser, registerUser, revealAccessToken } from '../generated/api.js';
import type { User } from '../generated/models.js';

const DEVICE_NAME = 'inwit-harmony';

async function issuePersonalToken(): Promise<string> {
  const existing = (await listAccessTokens()).find(item => item.name === DEVICE_NAME);
  const id = existing ? existing.id : (await createAccessToken({ name: DEVICE_NAME })).id;
  return (await revealAccessToken(id)).token;
}

// The native secure store only ever receives a verified personal token. The
// browser login cookie and password are transient and cannot reach the reader.
export async function authenticate(mode: string, username: string, secret: string,
  save: (value: string) => Promise<void>): Promise<User> {
  try {
    let personal = secret.trim();
    let expected = '';
    if (mode !== 'token') {
      if (mode === 'oidc') {
        beginOidc(secret);
        expected = (await getMe()).id;
      } else {
        const input = { email: username.trim(), password: secret };
        const auth = mode === 'register' ? await registerUser(input) : await loginUser(input);
        expected = auth.user.id;
      }
      personal = await issuePersonalToken();
    }
    if (!/^iwt_[A-Za-z0-9_-]{40,}$/.test(personal)) throw new Error('请填写有效的 Inwit 接口令牌');
    setSession(personal);
    const user = await getMe();
    if (!user?.id || (expected && expected !== user.id)) throw new Error('账号验证未通过，请重新登录');
    await save(personal);
    return user;
  } catch (error) {
    setSession('');
    throw error;
  }
}
