// Room-code server for Quantum Core (PeerJS signaling). Deploy this folder to a free host such as Render.
const { PeerServer } = require('peer');

const port = Number(process.env.PORT) || 9000;
PeerServer({
  port,
  path: '/',
  proxied: true,          // needed behind Render / Railway / Fly proxies
  allow_discovery: false,
  corsOptions: { origin: true }
});
console.log('Quantum Core peer server running on port ' + port);
