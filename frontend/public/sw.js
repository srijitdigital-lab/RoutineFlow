// public/sw.js
// Custom service worker to handle push notification events

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  if (event.data) {
    try {
      data = event.data.json();
    } catch (e) {
      data = { title: 'RoutineFlow Reminder', body: event.data.text() };
    }
  }

  const options = {
    body: data.body || 'You have a scheduled routine item due.',
    icon: '/icon-192.png',
    badge: '/favicon.svg',
    tag: 'task-reminder',
    renotify: true,
    data: {
      taskId: data.taskId,
      deviceId: data.deviceId
    },
    actions: [
      { action: 'done', title: '✓ Done' },
      { action: 'snooze', title: '⏰ Snooze 15m' }
    ]
  };

  event.waitUntil(
    self.registration.showNotification(data.title || 'RoutineFlow', options)
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const action = event.action;
  const taskId = event.notification.data?.taskId;

  if (action === 'done') {
    event.waitUntil(
      fetch(`/api/tasks/${taskId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'done' })
      })
    );
  } else if (action === 'snooze') {
    // Calculate new snooze time (+15 mins)
    const newTime = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    event.waitUntil(
      fetch(`/api/tasks/${taskId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'snoozed', scheduledTime: newTime })
      })
    );
  } else {
    // Open/focus the application
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
        for (const client of clientList) {
          if (client.url && 'focus' in client) {
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow('/');
        }
      })
    );
  }
});
