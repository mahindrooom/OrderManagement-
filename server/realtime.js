// Socket.io: authenticated connections, one room per supplier; staff alerts are routed per socket by city.
// Each socket receives only its own read model (staff: their city, supplier: own data only).
import { Server } from 'socket.io';
import { staffBoard, vendorBoard } from './services/views.js';

export function attachRealtime(httpServer, { engine, auth, notifier, corsOrigin }) {
  const io = new Server(httpServer, {
    cors: corsOrigin ? { origin: corsOrigin } : undefined,
    pingInterval: 20_000,
    pingTimeout: 20_000,
  });

  io.use((socket, next) => {
    const user = auth.userFromToken(socket.handshake.auth?.token);
    if (!user) return next(new Error('unauthorized'));
    socket.data.user = user;
    next();
  });

  // FR-37: each socket shows one city (handshake auth.city).
  const boardFor = (socket) => {
    const u = auth.userFromToken(socket.handshake.auth?.token);
    if (!u) return socket.disconnect(true); // token expired or user deactivated: stop the live feed
    return u.role === 'VENDOR' ? vendorBoard(engine, u, socket.handshake.auth?.city) : staffBoard(engine, u, socket.handshake.auth?.city);
  };
  io.on('connection', (socket) => {
    const u = socket.data.user;
    if (u.role === 'VENDOR') socket.join(`vendor:${u.vendor_id}`); // staff alerts are routed by current cities in notifier.staff
    const first = boardFor(socket);
    if (first) socket.emit('board', first);
    // Clients ask for a fresh copy after waking from background (mobile browsers drop sockets).
    let lastRefresh = 0;
    socket.on('refresh', () => {
      if (Date.now() - lastRefresh < 1000) return; // T-032: one rebuild per second per socket
      lastRefresh = Date.now();
      const b = boardFor(socket);
      if (b) socket.emit('board', b);
    });
  });

  // Coalesce bursts of changes into one publish (~<150 ms, well under the 2 s NFR).
  let timer = null;
  const publish = () => {
    timer = null;
    for (const socket of io.sockets.sockets.values()) socket.emit('board', boardFor(socket));
  };
  engine.onChange(() => {
    if (!timer) timer = setTimeout(publish, 120);
  });

  notifier.attach(io);
  return io;
}
