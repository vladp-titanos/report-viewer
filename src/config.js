const path = require('node:path');

function positivePort(value, fallback, name) {
  const port = Number(value || fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be an integer between 1 and 65535`);
  }
  return port;
}

function loadConfig(env = process.env) {
  const required = ['DRIVE_ROOT_FOLDER_ID', 'OAUTH_CLIENT_PATH'];
  for (const name of required) {
    if (!env[name]) {
      throw new Error(`Missing required environment variable: ${name}`);
    }
  }

  const config = {
    driveRootFolderId: env.DRIVE_ROOT_FOLDER_ID,
    oauthClientPath: path.resolve(env.OAUTH_CLIENT_PATH),
    tokenPath: path.resolve(env.TOKEN_PATH || '/data/token.json'),
    dbPath: path.resolve(env.DB_PATH || '/data/reports.db'),
    port: positivePort(env.PORT, 3000, 'PORT'),
    oauthCallbackPort: positivePort(
      env.OAUTH_CALLBACK_PORT,
      8080,
      'OAUTH_CALLBACK_PORT',
    ),
  };
  if (config.port === config.oauthCallbackPort) {
    throw new Error('PORT and OAUTH_CALLBACK_PORT must be different');
  }
  return config;
}

module.exports = { loadConfig };
