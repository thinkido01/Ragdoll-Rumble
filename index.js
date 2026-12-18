const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('colyseus');
const { WebSocketTransport } = require('@colyseus/ws-transport');
const { RumbleRoom } = require('./RumbleRoom');

const PORT = Number(process.env.PORT) || 2567;
const app = express();
app.get('/health', (req, res) => res.send('ok'));
const fs = require('fs');
const dir = fs.existsSync(path.join(__dirname, 'public', 'index.html')) ? path.join(__dirname, 'public') : __dirname;
app.use(express.static(dir));

const server = http.createServer(app);
const gameServer = new Server({ transport: new WebSocketTransport({ server }) });
gameServer.define('rumble', RumbleRoom).filterBy(['code']);
gameServer.listen(PORT).then(() => console.log(`Ragdoll Rumble server on http://localhost:${PORT}`));
