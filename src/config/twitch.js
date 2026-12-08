// tests set their own values (src/tests/setupEnv.js) and never read a developer's .env
if (process.env.NODE_ENV !== 'test') require('dotenv').config({ quiet: true });

// scopes approved in srs 3.1.3 
const SCOPES = [
'user:read:email',
'moderator:read:followers',
'channel:read:subscriptions',
'bits:read',
'channel:read:redemptions',
'user:read:chat'
];

// export config pulled from .env
module.exports = {
clientId: process.env.TWITCH_CLIENT_ID,
clientSecret: process.env.TWITCH_CLIENT_SECRET,
redirectUri: process.env.TWITCH_REDIRECT_URI,
scopes: SCOPES.join(' ')
};