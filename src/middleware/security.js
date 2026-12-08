const helmet = require('helmet');
const env = require('../config/env');

// security headers: no sniffing, no framing by other sites, a content security policy, ...
// scripts only from this site: the built react app has no inline scripts
const securityHeaders = helmet({
  contentSecurityPolicy: {
    directives: {
      'script-src': ["'self'"],
      'img-src': ["'self'", 'data:', 'https://static-cdn.jtvnw.net'], // twitch profile pictures
      // only force https once deployed, on http://localhost it would break every request
      'upgrade-insecure-requests': env.isProd ? [] : null
    }
  }
});

module.exports = { securityHeaders };