const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { google } = require('googleapis');

const DRIVE_READONLY_SCOPE =
  'https://www.googleapis.com/auth/drive.readonly';

function readClientCredentials(clientPath) {
  const document = JSON.parse(fs.readFileSync(clientPath, 'utf8'));
  const credentials = document.installed;

  if (!credentials?.client_id || !credentials?.client_secret) {
    throw new Error(
      'OAuth credentials must be a Google Desktop app client JSON file',
    );
  }
  return credentials;
}

function writeToken(tokenPath, credentials) {
  fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
  const temporaryPath = `${tokenPath}.${process.pid}.tmp`;
  fs.writeFileSync(
    temporaryPath,
    `${JSON.stringify(credentials, null, 2)}\n`,
    { mode: 0o600 },
  );
  fs.renameSync(temporaryPath, tokenPath);
}

function waitForAuthorization(client, callbackPort) {
  const redirectUri = `http://localhost:${callbackPort}/oauth2callback`;
  const state = crypto.randomBytes(24).toString('hex');
  const authorizationUrl = client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: [DRIVE_READONLY_SCOPE],
    redirect_uri: redirectUri,
    state,
  });

  return new Promise((resolve, reject) => {
    let settled = false;
    let authorizationTimeout;
    const finish = (error, tokens) => {
      if (settled) return;
      settled = true;
      clearTimeout(authorizationTimeout);
      server.close();
      if (error) reject(error);
      else resolve(tokens);
    };

    const server = http.createServer(async (request, response) => {
      const url = new URL(request.url, redirectUri);
      if (url.pathname !== '/oauth2callback') {
        response.writeHead(404).end('Not found');
        return;
      }
      if (url.searchParams.get('state') !== state) {
        response.writeHead(400).end('Invalid OAuth state');
        return;
      }
      if (url.searchParams.has('error')) {
        const error = url.searchParams.get('error');
        response.writeHead(400).end('Authorization was not completed');
        finish(new Error(`Google authorization failed: ${error}`));
        return;
      }

      const code = url.searchParams.get('code');
      if (!code) {
        response.writeHead(400).end('Missing authorization code');
        finish(new Error('OAuth callback did not include a code'));
        return;
      }

      try {
        const { tokens } = await client.getToken({
          code,
          redirect_uri: redirectUri,
        });
        response
          .writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
          .end('Authentication successful. You may close this tab.');
        finish(null, tokens);
      } catch (error) {
        response.writeHead(500).end('Failed to exchange authorization code');
        finish(error);
      }
    });

    server.once('error', (error) => finish(error));
    server.listen(callbackPort, '0.0.0.0', () => {
      console.log('\nGoogle Drive authorization is required.');
      console.log(`Open this URL in a browser:\n${authorizationUrl}\n`);
      console.log(
        `Waiting for the callback on localhost:${callbackPort}...`,
      );
    });
    authorizationTimeout = setTimeout(() => {
      finish(new Error('Google authorization timed out after 15 minutes'));
    }, 15 * 60 * 1000);
  });
}

function isInvalidGrant(error) {
  return (
    error?.response?.data?.error === 'invalid_grant' ||
    String(error?.message).includes('invalid_grant')
  );
}

async function createGoogleAuth({
  oauthClientPath,
  tokenPath,
  oauthCallbackPort,
}) {
  const credentials = readClientCredentials(oauthClientPath);
  const redirectUri =
    `http://localhost:${oauthCallbackPort}/oauth2callback`;
  const client = new google.auth.OAuth2(
    credentials.client_id,
    credentials.client_secret,
    redirectUri,
  );

  let persistedCredentials = {};
  client.on('tokens', (tokens) => {
    persistedCredentials = { ...persistedCredentials, ...tokens };
    writeToken(tokenPath, persistedCredentials);
  });

  let needsAuthorization = true;
  if (fs.existsSync(tokenPath)) {
    persistedCredentials = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    if (persistedCredentials.refresh_token) {
      try {
        // Force one refresh on startup so a revoked/expired refresh token
        // enters the local consent flow instead of failing later in a request.
        client.setCredentials({ ...persistedCredentials, expiry_date: 0 });
        await client.getAccessToken();
        needsAuthorization = false;
      } catch (error) {
        if (!isInvalidGrant(error)) throw error;
        console.warn('Cached Google token is no longer valid; reauthorizing.');
      }
    } else {
      console.warn('Cached Google token has no refresh token; reauthorizing.');
    }
  }

  if (needsAuthorization) {
    client.setCredentials({});
    persistedCredentials = {};
    persistedCredentials = await waitForAuthorization(
      client,
      oauthCallbackPort,
    );
    client.setCredentials(persistedCredentials);
    writeToken(tokenPath, persistedCredentials);
  }

  return client;
}

module.exports = {
  DRIVE_READONLY_SCOPE,
  createGoogleAuth,
  readClientCredentials,
};
