import { io } from 'socket.io-client';

let socket = null;

export const initSocket = (deviceId) => {
  if (socket) {
    socket.disconnect();
  }

  // The connection automatically routes through the Vite dev server proxy
  socket = io({
    query: { deviceId },
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: 5,
    reconnectionDelay: 2000
  });

  socket.on('connect', () => {
    console.log('🔌 WebSocket connected:', socket.id);
  });

  socket.on('disconnect', (reason) => {
    console.log('🔌 WebSocket disconnected:', reason);
  });

  return socket;
};

export const getSocket = () => socket;
