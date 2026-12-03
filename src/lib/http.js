// HTTPS requests to internal sites whose certificates come from the Fiteco CA (trusted through the Windows store)
const https = require('https');
const tls = require('tls');

// (class merge-ready / merge-not-ready, a label such as "Pas prête" and a detail line).
// The site's certificate is issued by the internal Fiteco CA, trusted through the Windows store.
// The secure context (all the Windows root certificates, parsed) is built once and shared: given as a `ca` list, it
// would be rebuilt synchronously for every new connection, freezing the server for ~70 ms each time. Connections are
// kept alive to be reused (Supervision indicators make dozens of calls to the same host).
// Built on the first request rather than at load, so that the server answers sooner when it starts.
let systemCaAgent;
const getSystemCaAgent = () => (systemCaAgent ??= new https.Agent({
  secureContext: tls.createSecureContext({ ca: [...tls.getCACertificates('default'), ...tls.getCACertificates('system')] }),
  keepAlive: true,
  maxSockets: 8,
}));

function fetchText(url, timeout = 10000) {
  return new Promise((resolve, reject) => {
    https.get(url, { agent: getSystemCaAgent(), timeout }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('timeout', function onTimeout() { this.destroy(new Error(`Délai dépassé pour ${url}`)); })
      .on('error', reject);
  });
}

module.exports = { fetchText };
