// Socket.io: authenticated connections, one room per supplier + one staff room.
// Each room receives only its own read model (staff: everything, supplier: own data only).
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

  io.on('connection', (socket) => {
    const u = socket.data.user;
    if (u.role === 'VENDOR') {
      socket.join(`vendor:${u.vendor_id}`);
      socket.emit('board', vendorBoard(engine, u.vendor_id));
    } else {
      socket.join('staff');
      socket.emit('board', staffBoard(engine));
    }
    // Clients ask for a fresh copy after waking from background (mobile browsers drop sockets).
    socket.on('refresh', () => {
      socket.emit('board', u.role === 'VENDOR' ? vendorBoard(engine, u.vendor_id) : staffBoard(engine));
    });
  });

  // Coalesce bursts of changes into one publish (~<150 ms, well under the 2 s NFR).
  let timer = null;
  const publish = () => {
    timer = null;
    const rooms = io.sockets.adapter.rooms;
    if (rooms.get('staff')?.size) io.to('staff').emit('board', staffBoard(engine));
    for (const [room, members] of rooms) {
      if (!room.startsWith('vendor:') || !members.size) continue;
      io.to(room).emit('board', vendorBoard(engine, room.slice(7)));
    }
  };
  engine.onChange(() => {
    if (!timer) timer = setTimeout(publish, 120);
  });

  notifier.attach(io);
  return io;
}
