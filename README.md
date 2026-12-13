# Quantum Core room server (free, ~5 minutes)

Room codes need a "signaling" server. The game uses PeerJS's free public one by default, which some phone networks block.
This folder is your own copy.

## Deploy on Render (free)
1. Put this `peer-server` folder in a GitHub repository (it can be its own repo).
2. On https://render.com choose **New > Web Service**, connect the repo.
3. Settings: Runtime **Node**, Build command `npm install`, Start command `npm start`, Instance type **Free**.
4. When it is live you get a URL like `quantum-peer.onrender.com`.
5. Open `network.js` in the game and set:
   ```js
   const PEER_SERVER = { host: 'quantum-peer.onrender.com', port: 443, path: '/', secure: true };
   ```
6. Test: open `https://quantum-peer.onrender.com/` in a browser. You should see a small JSON message.

Notes: free Render services go to sleep after about 15 minutes without use, so the first room code after a quiet period can take up to ~30-60 seconds.
