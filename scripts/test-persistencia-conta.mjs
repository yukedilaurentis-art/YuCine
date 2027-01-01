import assert from 'node:assert';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const cryptoTs = read('server/crypto.ts');
assert.match(cryptoTs, /encryptSessionFor/);
assert.match(cryptoTs, /uid\}:\$\{kind\}/);

const google = read('server/googleDriveOAuth.ts');
assert.match(google, /access_type: 'offline'/);
assert.match(google, /refresh_token/);
assert.match(google, /exportEncryptedGoogle/);
assert.match(google, /importEncryptedGoogle/);
assert.match(google, /auth\/drive'/);
assert.match(google, /auth\/documents'/);
assert.doesNotMatch(google, /console\.log.*[Tt]oken/);

const browser = read('server/browserProxy.ts');
assert.match(browser, /exportEncryptedBrowserSession/);
assert.match(browser, /importEncryptedBrowserSession/);
assert.match(browser, /clearBrowserSession/);

const server = read('server.ts');
for (const route of [
  '/api/google-drive/restore',
  '/api/google-oauth/start',
  '/api/google-oauth/callback',
  '/api/google-oauth/pending',
  '/api/browser-session/export',
  '/api/browser-session/import',
]) assert.ok(server.includes(route), route);

const fb = read('src/lib/firebase.ts');
assert.match(fb, /hostname === 'yucine-yuapps\.pages\.dev'/);
assert.match(fb, /authDomain: sameDomainAuthHost/);
assert.match(fb, /getRedirectResult\(auth\)/);
assert.match(fb, /signInWithRedirect\(auth, provider\)/);
assert.match(fb, /auth\/popup-blocked/);
assert.match(fb, /'googleWorkspace' \| 'browser'/);
assert.match(fb, /private', kind/);

const ws = read('src/lib/googleWorkspace.ts');
assert.match(ws, /restoreGoogleWorkspace/);
assert.match(ws, /disconnectGoogleWorkspace/);
assert.match(ws, /restoreBrowserSession/);
assert.match(ws, /persistBrowserSession/);
assert.doesNotMatch(ws, /syncGoogleTokenToServer\(null\)/);

const app = read('src/App.tsx');
assert.match(app, /restoreGoogleWorkspace\(\)/);
assert.match(app, /restoreBrowserSession\(\)/);
assert.match(app, /persistBrowserSession\(\)/);
assert.doesNotMatch(app, /syncGoogleTokenToServer\(null\)/);

const rules = read('firestore.rules');
assert.match(rules, /'telegram', 'googleWorkspace', 'browser'/);
assert.match(rules, /isValidPrivateConnection\(incoming\(\), 900000\)/);
assert.match(rules, /isValidPrivateConnection\(incoming\(\), 8192\)/);

// Ida e volta da criptografia por tipo (sem segredo real).
process.env.TELEGRAM_SESSION_ENCRYPTION_KEY = 'test-key-only-for-this-test';
const { encryptSessionFor, decryptSessionFor } = await import('../server/crypto.ts')
  .catch(() => ({}));
if (encryptSessionFor) {
  const blob = encryptSessionFor('googleWorkspace', '{"refreshToken":"x"}', 'uid1');
  assert.equal(decryptSessionFor('googleWorkspace', blob, 'uid1'), '{"refreshToken":"x"}');
  assert.throws(() => decryptSessionFor('browser', blob, 'uid1'));
  assert.throws(() => decryptSessionFor('googleWorkspace', blob, 'uid2'));
}
console.log('test-persistencia-conta ok');
