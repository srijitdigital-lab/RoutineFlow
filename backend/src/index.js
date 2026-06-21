// src/index.js
require('dotenv').config();
const OpenAI = require('openai');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const webpush = require('web-push');
const cron = require('node-cron');
const Database = require('better-sqlite3');
const crypto = require('crypto');
const cors = require('cors');

// Initialize SQLite database
const db = new Database('routineflow.db');

// Create SQLite tables
db.exec(`
  CREATE TABLE IF NOT EXISTS devices (
    deviceId TEXT PRIMARY KEY,
    pushSubscription TEXT,
    createdAt TEXT,
    updatedAt TEXT
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    deviceId TEXT,
    title TEXT,
    scheduledTime TEXT,
    recurring INTEGER DEFAULT 0,
    status TEXT DEFAULT 'pending',
    createdAt TEXT,
    updatedAt TEXT
  );

  CREATE TABLE IF NOT EXISTS suggestions (
    deviceId TEXT PRIMARY KEY,
    contextHash TEXT,
    suggestionText TEXT,
    generatedAt TEXT
  );
`);

console.log('SQLite Database connected and tables verified');

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

// Configure Web Push VAPID keys
let vapidPublicKey = process.env.VAPID_PUBLIC_KEY;
let vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;
if (!vapidPublicKey || !vapidPrivateKey) {
  const keys = webpush.generateVAPIDKeys();
  vapidPublicKey = keys.publicKey;
  vapidPrivateKey = keys.privateKey;
  console.log('Generated fresh VAPID keys for this session');
}

webpush.setVapidDetails(
  'mailto:support@routineflow.app',
  vapidPublicKey,
  vapidPrivateKey
);

// --- OpenAI API Init ---
const hasOpenAI = process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY !== 'YOUR_OPENAI_API_KEY';
let openai = null;
if (hasOpenAI) {
  openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
}

// --- API Endpoints ---

// Get VAPID public key for push subscription
app.get('/api/push/key', (req, res) => {
  res.json({ publicKey: vapidPublicKey });
});

// Register device and store/update pushSubscription
app.post('/api/device', (req, res) => {
  try {
    const { deviceId, pushSubscription } = req.body;
    if (!deviceId) return res.status(400).json({ error: 'deviceId is required' });

    const now = new Date().toISOString();
    const subStr = pushSubscription ? JSON.stringify(pushSubscription) : null;

    const existing = db.prepare('SELECT * FROM devices WHERE deviceId = ?').get(deviceId);
    if (existing) {
      db.prepare('UPDATE devices SET pushSubscription = ?, updatedAt = ? WHERE deviceId = ?')
        .run(subStr, now, deviceId);
    } else {
      db.prepare('INSERT INTO devices (deviceId, pushSubscription, createdAt, updatedAt) VALUES (?, ?, ?, ?)')
        .run(deviceId, subStr, now, now);
    }
    res.json({ success: true });
  } catch (err) {
    console.error('Error in /api/device:', err);
    res.status(500).json({ error: err.message });
  }
});

// Save push subscription endpoint
app.post('/api/push/subscribe', (req, res) => {
  try {
    const { deviceId, subscription } = req.body;
    if (!deviceId) return res.status(400).json({ error: 'deviceId is required' });

    const now = new Date().toISOString();
    const subStr = subscription ? JSON.stringify(subscription) : null;

    const existing = db.prepare('SELECT * FROM devices WHERE deviceId = ?').get(deviceId);
    if (existing) {
      db.prepare('UPDATE devices SET pushSubscription = ?, updatedAt = ? WHERE deviceId = ?')
        .run(subStr, now, deviceId);
    } else {
      db.prepare('INSERT INTO devices (deviceId, pushSubscription, createdAt, updatedAt) VALUES (?, ?, ?, ?)')
        .run(deviceId, subStr, now, now);
    }
    res.json({ success: true });
  } catch (err) {
    console.error('Error in /api/push/subscribe:', err);
    res.status(500).json({ error: err.message });
  }
});

// Fetch tasks for a device (handles JIT daily reset of recurring tasks)
app.get('/api/tasks', (req, res) => {
  try {
    const { deviceId } = req.query;
    if (!deviceId) return res.status(400).json({ error: 'deviceId is required' });

    const now = new Date();
    const todayStr = now.toISOString().split('T')[0];

    const tasks = db.prepare('SELECT * FROM tasks WHERE deviceId = ?').all(deviceId);
    let changed = false;

    for (const task of tasks) {
      if (task.recurring) {
        const taskUpdateDate = task.updatedAt ? task.updatedAt.split('T')[0] : '';
        if (taskUpdateDate !== todayStr) {
          // Repopulate for the new day
          let newScheduledTime = task.scheduledTime;
          if (task.scheduledTime) {
            const timePart = task.scheduledTime.split('T')[1] || '12:00:00.000Z';
            newScheduledTime = `${todayStr}T${timePart}`;
          }

          db.prepare("UPDATE tasks SET status = 'pending', scheduledTime = ?, updatedAt = ? WHERE id = ?")
            .run(newScheduledTime, now.toISOString(), task.id);
          changed = true;
        }
      }
    }

    const finalTasks = changed
      ? db.prepare('SELECT * FROM tasks WHERE deviceId = ?').all(deviceId)
      : tasks;

    const formatted = finalTasks.map(t => ({
      ...t,
      recurring: !!t.recurring
    }));

    res.json(formatted);
  } catch (err) {
    console.error('Error in /api/tasks GET:', err);
    res.status(500).json({ error: err.message });
  }
});

// Create task
app.post('/api/tasks', (req, res) => {
  try {
    const { deviceId, title, scheduledTime, recurring } = req.body;
    if (!deviceId || !title) return res.status(400).json({ error: 'deviceId and title are required' });

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const isRecurring = recurring ? 1 : 0;

    db.prepare(`
      INSERT INTO tasks (id, deviceId, title, scheduledTime, recurring, status, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(id, deviceId, title, scheduledTime || null, isRecurring, now, now);

    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    const formattedTask = { ...task, recurring: !!task.recurring };

    io.to(deviceId).emit('task:update', formattedTask);
    res.json(formattedTask);
  } catch (err) {
    console.error('Error in /api/tasks POST:', err);
    res.status(500).json({ error: err.message });
  }
});

// Update task status, title, time, or recurrence
app.patch('/api/tasks/:id', (req, res) => {
  try {
    const { id } = req.params;
    const { status, scheduledTime, title, recurring } = req.body;

    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    if (!task) return res.status(404).json({ error: 'Task not found' });

    const now = new Date().toISOString();
    const newStatus = status !== undefined ? status : task.status;
    const newScheduledTime = scheduledTime !== undefined ? scheduledTime : task.scheduledTime;
    const newTitle = title !== undefined ? title : task.title;
    const newRecurring = recurring !== undefined ? (recurring ? 1 : 0) : task.recurring;

    db.prepare('UPDATE tasks SET status = ?, scheduledTime = ?, title = ?, recurring = ?, updatedAt = ? WHERE id = ?')
      .run(newStatus, newScheduledTime, newTitle, newRecurring, now, id);

    const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    const formattedTask = { ...updated, recurring: !!updated.recurring };

    io.to(formattedTask.deviceId).emit('task:update', formattedTask);
    res.json(formattedTask);
  } catch (err) {
    console.error('Error in /api/tasks PATCH:', err);
    res.status(500).json({ error: err.message });
  }
});

// Delete task
app.delete('/api/tasks/:id', (req, res) => {
  try {
    const { id } = req.params;
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    if (!task) return res.status(404).json({ error: 'Task not found' });

    db.prepare('DELETE FROM tasks WHERE id = ?').run(id);

    io.to(task.deviceId).emit('task:update', { id, deleted: true });
    res.json({ success: true });
  } catch (err) {
    console.error('Error in /api/tasks DELETE:', err);
    res.status(500).json({ error: err.message });
  }
});

// AI suggestions endpoint with caching and heuristic fallbacks
app.get('/api/suggestions', async (req, res) => {
  try {
    const { deviceId, forceRefresh } = req.query;
    if (!deviceId) return res.status(400).json({ error: 'deviceId is required' });

    const tasks = db.prepare('SELECT * FROM tasks WHERE deviceId = ?').all(deviceId);
    const taskSummary = tasks.map(t => `${t.title} (${t.status}, scheduled:${t.scheduledTime || 'none'})`).sort().join('|');
    const contextHash = crypto.createHash('md5').update(taskSummary || 'no-tasks').digest('hex');

    const cached = db.prepare('SELECT * FROM suggestions WHERE deviceId = ?').get(deviceId);
    const cacheValidHours = 2;

    if (cached && cached.contextHash === contextHash && forceRefresh !== 'true') {
      const generatedAt = new Date(cached.generatedAt);
      const diffMs = new Date() - generatedAt;
      if (diffMs < cacheValidHours * 60 * 60 * 1000) {
        return res.json({ suggestion: cached.suggestionText, cached: true });
      }
    }

    let suggestionText = '';

    if (openai) {
      try {
        const prompt = `You are RoutineFlow Assistant, a minimalist real-time routine optimization model.
Analyze the user's tasks/schedule for today and suggest 1-3 short, highly-specific optimization tips or task reminders.
DO NOT use generic productivity clichés. Be direct, helpful, and concise. Maximum 2 sentences.

Current Tasks:
${tasks.map((t, idx) => `- [${t.status}] "${t.title}" ${t.scheduledTime ? `at ${t.scheduledTime.split('T')[1]?.slice(0, 5) || ''}` : ''}`).join('\n') || '(No tasks scheduled)'}`;

        const response = await openai.chat.completions.create({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 150,
          temperature: 0.7
        });
        suggestionText = response.choices[0].message.content.trim();
      } catch (err) {
        console.error('OpenAI Error, falling back to heuristics:', err.message);
        suggestionText = generateHeuristicSuggestion(tasks);
      }
    } else {
      // Use fallback heuristics
      suggestionText = generateHeuristicSuggestion(tasks);
    }

    // Cache the suggestion
    const nowStr = new Date().toISOString();
    db.prepare(`
      INSERT INTO suggestions (deviceId, contextHash, suggestionText, generatedAt)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(deviceId) DO UPDATE SET
        contextHash = excluded.contextHash,
        suggestionText = excluded.suggestionText,
        generatedAt = excluded.generatedAt
    `).run(deviceId, contextHash, suggestionText, nowStr);

    res.json({ suggestion: suggestionText, cached: false });
  } catch (err) {
    console.error('Error in /api/suggestions:', err);
    res.status(500).json({ error: err.message });
  }
});

// Heuristic fallback generator
function generateHeuristicSuggestion(tasks) {
  if (tasks.length === 0) {
    return "Your routine is clear. Log a few simple tasks (e.g. 'morning stretch' or 'read 10 mins') to kickstart today's Flow.";
  }

  const overdue = tasks.filter(t => t.status === 'overdue');
  if (overdue.length > 0) {
    return `You have ${overdue.length} overdue task(s). Reschedule or snooze them now to keep your dashboard clean and focused.`;
  }

  const pending = tasks.filter(t => t.status === 'pending');
  const done = tasks.filter(t => t.status === 'done');

  if (pending.length === 0) {
    return "All tasks completed! Take a moment to disconnect, rest, and celebrate your focus.";
  }

  const unscheduled = pending.filter(t => !t.scheduledTime);
  if (unscheduled.length > 0) {
    return `You have ${unscheduled.length} pending task(s) without a set time. Assign a time slot to reduce decision fatigue.`;
  }

  // General helpful minimalist tips
  const tips = [
    "Group similar time-based tasks together to reduce mental context-switching.",
    "If a scheduled task takes under 2 minutes, tackle it immediately instead of snoozing.",
    "Add a 15-minute buffer after intensive tasks to recharge before your next scheduled event.",
    "Keep your daily objective count under 5 to protect your focus and ensure high quality work."
  ];
  return tips[Math.floor(Math.random() * tips.length)];
}

// --- Socket.io Handlers ---
io.on('connection', socket => {
  const { deviceId } = socket.handshake.query;
  if (deviceId) {
    socket.join(deviceId);
    console.log(`🔌 Device joined room: ${deviceId}`);
  }

  socket.on('disconnect', () => {
    console.log(`🔌 Device disconnected: ${socket.id}`);
  });
});

// --- cron overdue task checker (runs every minute) ---
cron.schedule('* * * * *', () => {
  try {
    const now = new Date().toISOString();
    // Query tasks that are pending and scheduled in the past
    const overdueTasks = db.prepare("SELECT * FROM tasks WHERE status = 'pending' AND scheduledTime IS NOT NULL AND scheduledTime <= ?").all(now);

    for (const task of overdueTasks) {
      db.prepare("UPDATE tasks SET status = 'overdue', updatedAt = ? WHERE id = ?").run(now, task.id);
      const updated = db.prepare("SELECT * FROM tasks WHERE id = ?").get(task.id);
      const formattedTask = { ...updated, recurring: !!updated.recurring };

      // Broadcast to room
      io.to(task.deviceId).emit('task:update', formattedTask);

      // Trigger Web Push notification if subscribed
      const device = db.prepare("SELECT * FROM devices WHERE deviceId = ?").get(task.deviceId);
      if (device && device.pushSubscription) {
        try {
          const payload = JSON.stringify({
            title: 'Task Overdue!',
            body: `"${task.title}" is due now.`,
            taskId: task.id
          });
          webpush.sendNotification(JSON.parse(device.pushSubscription), payload)
            .catch(err => console.error('Push error:', err));
        } catch (e) {
          console.error('Push serialization error:', e.message);
        }
      }
    }
  } catch (err) {
    console.error('Overdue cron error:', err);
  }
});

// --- Server Port Setup ---
const PORT = process.env.PORT || 4000;
server.listen(PORT, () => {
  console.log(`🚀 Backend listening on http://localhost:${PORT}`);
});
