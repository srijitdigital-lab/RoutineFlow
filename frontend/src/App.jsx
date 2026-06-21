import { useState, useEffect, useRef } from 'react';
import { initSocket, getSocket } from './socket';
import './App.css';

// Helper to convert VAPID public key
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/\-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function App() {
  const [deviceId, setDeviceId] = useState('');
  const [tasks, setTasks] = useState([]);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskTime, setNewTaskTime] = useState('');
  const [newTaskRecurring, setNewTaskRecurring] = useState(false);
  
  // Settings & Theme
  const [isDarkMode, setIsDarkMode] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  
  // Suggestion Engine
  const [suggestion, setSuggestion] = useState('');
  const [isSuggestionLoading, setIsSuggestionLoading] = useState(false);
  
  // Push Notifications State
  const [swRegistration, setSwRegistration] = useState(null);
  const [notificationPermission, setNotificationPermission] = useState('default');
  const [isPushSubscribed, setIsPushSubscribed] = useState(false);
  const [showNotificationPrompt, setShowNotificationPrompt] = useState(false);

  // Minute ticker for updating relative due times
  const [timeTicker, setTimeTicker] = useState(Date.now());

  // Init Device ID and Service Worker
  useEffect(() => {
    // 1. Get or generate anonymous device ID
    let id = localStorage.getItem('routineflow_device_id');
    if (!id) {
      id = 'device_' + Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
      localStorage.setItem('routineflow_device_id', id);
    }
    setDeviceId(id);

    // 2. Load preferred theme
    const savedTheme = localStorage.getItem('routineflow_theme');
    if (savedTheme) {
      setIsDarkMode(savedTheme === 'dark');
    } else {
      setIsDarkMode(window.matchMedia('(prefers-color-scheme: dark)').matches);
    }

    // 3. Register Service Worker for Push Notifications
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js')
        .then((reg) => {
          console.log('Service Worker registered successfully:', reg);
          setSwRegistration(reg);
          
          // Sync notification permission state
          setNotificationPermission(Notification.permission);
          
          if (Notification.permission === 'granted') {
            checkSubscription(reg, id);
          } else if (Notification.permission === 'default') {
            // We soft-prompt after tasks exist
            setShowNotificationPrompt(true);
          }
        })
        .catch((err) => {
          console.error('Service Worker registration failed:', err);
        });
    }
  }, []);

  // Sync dark/light theme class on document element
  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add('dark-theme');
      document.documentElement.classList.remove('light-theme');
      localStorage.setItem('routineflow_theme', 'dark');
    } else {
      document.documentElement.classList.add('light-theme');
      document.documentElement.classList.remove('dark-theme');
      localStorage.setItem('routineflow_theme', 'light');
    }
  }, [isDarkMode]);

  // Connect WebSockets and Load Tasks
  useEffect(() => {
    if (!deviceId) return;

    // Fetch initial task list
    fetch(`/api/tasks?deviceId=${deviceId}`)
      .then((res) => res.json())
      .then((data) => {
        setTasks(data);
      })
      .catch((err) => console.error('Failed to load tasks:', err));

    // Connect to WebSocket room
    const socket = initSocket(deviceId);

    // Listen to real-time task updates
    socket.on('task:update', (updatedTask) => {
      setTasks((prevTasks) => {
        if (updatedTask.deleted) {
          return prevTasks.filter((t) => t.id !== updatedTask.id);
        }
        const exists = prevTasks.some((t) => t.id === updatedTask.id);
        if (exists) {
          return prevTasks.map((t) => (t.id === updatedTask.id ? updatedTask : t));
        } else {
          return [...prevTasks, updatedTask];
        }
      });
    });

    // Auto-fetch suggestions on load
    fetchSuggestions(false);

    // Set up a 10s ticker for real-time countdown updates
    const ticker = setInterval(() => {
      setTimeTicker(Date.now());
    }, 10000);

    return () => {
      socket.off('task:update');
      socket.disconnect();
      clearInterval(ticker);
    };
  }, [deviceId]);

  // Check if active subscription exists
  const checkSubscription = async (reg, currentDeviceId) => {
    try {
      const sub = await reg.pushManager.getSubscription();
      setIsPushSubscribed(!!sub);
      if (sub) {
        // Sync subscription with backend
        await fetch('/api/push/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId: currentDeviceId, subscription: sub })
        });
      }
    } catch (e) {
      console.error('Error checking push subscription:', e);
    }
  };

  // Subscribe to Push Notifications
  const handleEnableNotifications = async () => {
    if (!swRegistration) return;
    
    try {
      const permission = await Notification.requestPermission();
      setNotificationPermission(permission);
      setShowNotificationPrompt(false);

      if (permission === 'granted') {
        const res = await fetch('/api/push/key');
        const { publicKey } = await res.json();

        const subscription = await swRegistration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey)
        });

        await fetch('/api/push/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId, subscription })
        });

        setIsPushSubscribed(true);
      }
    } catch (err) {
      console.error('Push subscription failed:', err);
    }
  };

  // Suggestion Fetching
  const fetchSuggestions = (force = false) => {
    if (!deviceId) return;
    setIsSuggestionLoading(true);
    fetch(`/api/suggestions?deviceId=${deviceId}&forceRefresh=${force}`)
      .then((res) => res.json())
      .then((data) => {
        setSuggestion(data.suggestion);
        setIsSuggestionLoading(false);
      })
      .catch((err) => {
        console.error('Failed to load suggestions:', err);
        setIsSuggestionLoading(false);
      });
  };

  // Handle task adding
  const handleAddTask = (e) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;

    let isoTime = null;
    if (newTaskTime) {
      const [hours, minutes] = newTaskTime.split(':');
      const date = new Date();
      date.setHours(parseInt(hours), parseInt(minutes), 0, 0);
      isoTime = date.toISOString();
    }

    const payload = {
      deviceId,
      title: newTaskTitle.trim(),
      scheduledTime: isoTime,
      recurring: newTaskRecurring
    };

    fetch('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
      .then((res) => res.json())
      .then(() => {
        setNewTaskTitle('');
        setNewTaskTime('');
        setNewTaskRecurring(false);
        // Soft prompt for notifications if it was dismissed or default
        if (Notification.permission === 'default') {
          setShowNotificationPrompt(true);
        }
        // Auto trigger suggestion updates
        setTimeout(() => fetchSuggestions(false), 800);
      })
      .catch((err) => console.error('Failed to create task:', err));
  };

  // Update status or other attributes
  const updateTaskStatus = (id, newStatus) => {
    fetch(`/api/tasks/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: newStatus })
    })
      .then((res) => res.json())
      .then(() => {
        setTimeout(() => fetchSuggestions(false), 800);
      })
      .catch((err) => console.error('Failed to update task status:', err));
  };

  // Delete task
  const deleteTask = (id) => {
    fetch(`/api/tasks/${id}`, {
      method: 'DELETE'
    })
      .then((res) => res.json())
      .then(() => {
        setTimeout(() => fetchSuggestions(false), 800);
      })
      .catch((err) => console.error('Failed to delete task:', err));
  };

  // Snooze a task by 15 minutes
  const handleSnoozeTask = (id, currentScheduledTime) => {
    const baseTime = currentScheduledTime ? new Date(currentScheduledTime).getTime() : Date.now();
    const newTime = new Date(baseTime + 15 * 60 * 1000).toISOString();

    fetch(`/api/tasks/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'pending', scheduledTime: newTime })
    })
      .then((res) => res.json())
      .then(() => {
        setTimeout(() => fetchSuggestions(false), 800);
      })
      .catch((err) => console.error('Failed to snooze task:', err));
  };

  // Clear device storage and clean server side
  const handleClearAllData = async () => {
    if (!window.confirm('This will wipe all your tasks and notification configurations permanently. Are you sure?')) {
      return;
    }

    try {
      // Delete tasks locally
      for (const t of tasks) {
        await fetch(`/api/tasks/${t.id}`, { method: 'DELETE' });
      }

      // Unsubscribe push if enabled
      if (swRegistration) {
        const sub = await swRegistration.pushManager.getSubscription();
        if (sub) {
          await sub.unsubscribe();
        }
      }

      localStorage.removeItem('routineflow_device_id');
      localStorage.removeItem('routineflow_theme');
      window.location.reload();
    } catch (e) {
      console.error('Error wiping data:', e);
    }
  };

  // Formatting utility for time display
  const formatTimeText = (isoString) => {
    if (!isoString) return '';
    const date = new Date(isoString);
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  // Calculate live countdown string
  const getCountdownLabel = (task) => {
    if (task.status === 'done') return 'Completed';
    if (!task.scheduledTime) return '';

    const dueTime = new Date(task.scheduledTime).getTime();
    const diffMs = dueTime - Date.now();
    const diffMins = Math.round(diffMs / 60000);

    if (task.status === 'overdue' || diffMins <= 0) {
      return 'Overdue';
    }

    if (diffMins < 60) {
      return `${diffMins}m left`;
    }

    const diffHours = Math.floor(diffMins / 60);
    const remainingMins = diffMins % 60;
    return `${diffHours}h ${remainingMins}m left`;
  };

  // Sort and filter tasks
  const pendingAndOverdueTasks = tasks.filter(t => t.status !== 'done');
  const completedTasks = tasks.filter(t => t.status === 'done');

  return (
    <div className="app-container">
      {/* Upper header segment */}
      <header className="app-header">
        <div className="brand-section">
          <h1>RoutineFlow</h1>
          <p className="subtitle">Real-Time Multitasking & Routine Assistant</p>
        </div>
        <div className="header-actions">
          <div className="badge-pill">
            <span className="badge-dot"></span>
            {pendingAndOverdueTasks.length} pending
          </div>
          <button 
            className="btn-icon" 
            onClick={() => setShowSettings(!showSettings)} 
            aria-label="Settings"
            title="Settings"
          >
            ⚙️
          </button>
        </div>
      </header>

      {/* Settings Modal/Panel */}
      {showSettings && (
        <div className="settings-panel card">
          <div className="settings-header">
            <h3>Configuration</h3>
            <button className="btn-close" onClick={() => setShowSettings(false)}>×</button>
          </div>
          <div className="settings-body">
            <div className="settings-row">
              <span>Theme</span>
              <button 
                className="btn-toggle" 
                onClick={() => setIsDarkMode(!isDarkMode)}
              >
                {isDarkMode ? '🌙 Dark Mode' : '☀️ Light Mode'}
              </button>
            </div>
            <div className="settings-row">
              <span>Push Notifications</span>
              <button 
                className="btn-toggle" 
                onClick={handleEnableNotifications}
                disabled={notificationPermission === 'granted' && isPushSubscribed}
              >
                {notificationPermission === 'granted' && isPushSubscribed ? '✓ Enabled' : '🔔 Enable'}
              </button>
            </div>
            <div className="settings-row danger-zone">
              <span>Reset Profile</span>
              <button className="btn-danger" onClick={handleClearAllData}>
                Wipe Local & Server Data
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Soft Notification Request Prompt */}
      {showNotificationPrompt && (
        <div className="notification-prompt-banner card">
          <div className="prompt-content">
            <p><strong>Never slip behind.</strong> Get real-time push notifications even when the tab is closed.</p>
          </div>
          <div className="prompt-actions">
            <button className="btn-primary" onClick={handleEnableNotifications}>Enable Reminders</button>
            <button className="btn-secondary" onClick={() => setShowNotificationPrompt(false)}>Maybe Later</button>
          </div>
        </div>
      )}

      {/* Suggestion AI Engine Box */}
      <section className="suggestion-box card">
        <div className="suggestion-header">
          <div className="title-group">
            <span className="sparkle">✦</span>
            <h3>Flow Optimization Suggestions</h3>
          </div>
          <button 
            className="btn-refresh" 
            onClick={() => fetchSuggestions(true)}
            disabled={isSuggestionLoading}
          >
            {isSuggestionLoading ? 'Optimizing...' : 'Suggest something'}
          </button>
        </div>
        <div className="suggestion-content">
          {isSuggestionLoading ? (
            <div className="loader-placeholder">
              <div className="spinner"></div>
              <span>Analyzing schedule contexts...</span>
            </div>
          ) : (
            <p className="suggestion-text">
              {suggestion || "Your day is in motion. Click 'Suggest something' for an AI-generated analysis of your tasks."}
            </p>
          )}
        </div>
      </section>

      {/* Inline Task Creator Form */}
      <section className="task-creator-section card">
        <form onSubmit={handleAddTask} className="creator-form">
          <input 
            type="text" 
            placeholder="Type a task/routine item..." 
            value={newTaskTitle}
            onChange={(e) => setNewTaskTitle(e.target.value)}
            className="input-title"
            required
          />
          <div className="form-controls">
            <div className="input-group">
              <span className="control-label">Time</span>
              <input 
                type="time" 
                value={newTaskTime}
                onChange={(e) => setNewTaskTime(e.target.value)}
                className="input-time"
              />
            </div>
            <button 
              type="button" 
              className={`btn-control-toggle ${newTaskRecurring ? 'active' : ''}`}
              onClick={() => setNewTaskRecurring(!newTaskRecurring)}
              title="Toggle daily recurrence"
            >
              🔁 Daily
            </button>
            <button type="submit" className="btn-submit-task">
              Add Objective
            </button>
          </div>
        </form>
      </section>

      {/* Today's Flow Lists */}
      <main className="dashboard-content">
        <section className="task-group-section">
          <h2>Today's Flow</h2>
          {pendingAndOverdueTasks.length === 0 ? (
            <div className="empty-state">
              <p>No pending objectives. Add a task above to schedule your day.</p>
            </div>
          ) : (
            <div className="tasks-list">
              {pendingAndOverdueTasks.map((task) => {
                const isOverdue = task.status === 'overdue';
                const countdown = getCountdownLabel(task);
                
                return (
                  <div 
                    key={task.id} 
                    className={`task-row card ${isOverdue ? 'overdue-glow' : ''} ${task.recurring ? 'recurring-border' : ''}`}
                  >
                    <div className="task-left">
                      <button 
                        className="btn-checkbox" 
                        onClick={() => updateTaskStatus(task.id, 'done')}
                        title="Mark Done"
                      >
                        ✓
                      </button>
                      <div className="task-text">
                        <span className="task-title">{task.title}</span>
                        <div className="task-meta">
                          {task.scheduledTime && (
                            <span className="task-time-label">
                              ⏰ {formatTimeText(task.scheduledTime)}
                            </span>
                          )}
                          {task.recurring && <span className="recurring-tag">🔁 Daily</span>}
                        </div>
                      </div>
                    </div>
                    <div className="task-right">
                      {countdown && (
                        <span className={`countdown-tag ${isOverdue ? 'overdue' : 'upcoming'}`}>
                          {countdown}
                        </span>
                      )}
                      <div className="row-actions">
                        {task.scheduledTime && (
                          <button 
                            className="btn-action snooze"
                            onClick={() => handleSnoozeTask(task.id, task.scheduledTime)}
                            title="Snooze 15m"
                          >
                            Snooze
                          </button>
                        )}
                        <button 
                          className="btn-action skip"
                          onClick={() => updateTaskStatus(task.id, 'done')}
                          title="Skip task"
                        >
                          Skip
                        </button>
                        <button 
                          className="btn-action delete"
                          onClick={() => deleteTask(task.id)}
                          title="Delete task"
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {completedTasks.length > 0 && (
          <section className="task-group-section completed-section">
            <details open>
              <summary>
                <h2>Completed ({completedTasks.length})</h2>
              </summary>
              <div className="tasks-list">
                {completedTasks.map((task) => (
                  <div key={task.id} className="task-row card completed-row">
                    <div className="task-left">
                      <button 
                        className="btn-checkbox checked" 
                        onClick={() => updateTaskStatus(task.id, 'pending')}
                        title="Mark Pending"
                      >
                        ✓
                      </button>
                      <div className="task-text">
                        <span className="task-title">{task.title}</span>
                        <div className="task-meta">
                          {task.scheduledTime && (
                            <span className="task-time-label">
                              ⏰ {formatTimeText(task.scheduledTime)}
                            </span>
                          )}
                          {task.recurring && <span className="recurring-tag">🔁 Daily</span>}
                        </div>
                      </div>
                    </div>
                    <div className="task-right">
                      <span className="countdown-tag completed">Done</span>
                      <button 
                        className="btn-action delete"
                        onClick={() => deleteTask(task.id)}
                        title="Delete task"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </details>
          </section>
        )}
      </main>

      <footer className="footer-credits">
        <p>RoutineFlow is login-free. Data is persisted securely on this device.</p>
      </footer>
    </div>
  );
}

export default App;
