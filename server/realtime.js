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
  const emitBoard = (socket) => {
    const b = boardFor(socket);
    if (!b) return;
    socket.data.city = b.city; // the city this screen shows, for scoped publishes
    socket.emit('board', b);
  };
  io.on('connection', (socket) => {
    const u = socket.data.user;
    if (u.role === 'VENDOR') socket.join(`vendor:${u.vendor_id}`); // staff alerts are routed by current cities in notifier.staff
    emitBoard(socket);
    // Clients ask for a fresh copy after waking from background (mobile browsers drop sockets).
    let lastRefresh = 0;
    socket.on('refresh', () => {
      if (Date.now() - lastRefresh < 1000) return; // T-032: one rebuild per second per socket
      lastRefresh = Date.now();
      emitBoard(socket);
    });
  });

  // FR-46 AC5: signing out cuts off that login's open screens (a lost phone) at once.
  auth.onSignOut = () => {
    for (const socket of io.sockets.sockets.values()) if (!auth.userFromToken(socket.handshake.auth?.token)) socket.disconnect(true);
  };

  // Coalesce bursts of changes into one publish (~<150 ms, well under the 2 s NFR).
  // T-031: a change scoped to { city, vendors } rebuilds only that city's staff screens and those suppliers' screens.
  let timer = null;
  let due = null; // null | { all: true } | { cities: Set, vendors: Set }
  const publish = () => {
    const d = due;
    timer = null;
    due = null;
    for (const socket of io.sockets.sockets.values()) {
      const u = socket.data.user;
      if (!d.all && (u.role === 'VENDOR' ? !d.vendors.has(u.vendor_id) : !d.cities.has(String(socket.data.city || '').toLowerCase()))) continue;
      emitBoard(socket);
    }
  };
  engine.onChange((scope) => {
    if (!scope) due = { all: true };
    else if (!due?.all) {
      due ||= { cities: new Set(), vendors: new Set() };
      due.cities.add(String(scope.city).toLowerCase());
      for (const v of scope.vendors || []) due.vendors.add(v);
    }
    if (!timer) timer = setTimeout(publish, 120);
  });

  notifier.attach(io);
  return io;
}
