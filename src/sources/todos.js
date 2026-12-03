// "Todo" tile: reminders with an urgency level
const fs = require('fs');
const path = require('path');

// To-do reminders, kept in the user's profile: not in the temp folder (they must survive a cleanup), and not next to
// the server, where writing them would trigger node --watch, restart the server and reload the page
const TODOS_FILE = path.join(require('os').homedir(), '.mydashboard', 'todos.json');
fs.mkdirSync(path.dirname(TODOS_FILE), { recursive: true });
const TODO_LEVELS = ['vital', 'urgent', 'modere', 'chill'];

function readTodos() {
  try {
    return JSON.parse(fs.readFileSync(TODOS_FILE, 'utf8'));
  } catch {
    return [];
  }
}

// Text of a reminder on one line, checked
function cleanText(text) {
  const clean = String(text || '').trim().replace(/\s+/g, ' ');
  if (!clean) throw new Error('Le rappel est vide');
  if (clean.length > 300) throw new Error('Rappel trop long (300 caractères max)');
  return clean;
}

// action: 'add' (text, level), 'edit' (id, text), 'level' (id, level) or 'delete' (id)
function updateTodos({ action, id, text, level }) {
  const todos = readTodos();
  if (action === 'add') {
    const clean = cleanText(text);
    if (!TODO_LEVELS.includes(level)) throw new Error("Niveau d'urgence inconnu");
    todos.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text: clean, level, createdAt: new Date().toISOString() });
  } else {
    const todo = todos.find((t) => t.id === id);
    if (!todo) throw new Error('Rappel introuvable');
    if (action === 'edit') todo.text = cleanText(text);
    else if (action === 'level') {
      if (!TODO_LEVELS.includes(level)) throw new Error("Niveau d'urgence inconnu");
      todo.level = level;
    } else if (action === 'delete') todos.splice(todos.indexOf(todo), 1);
    else throw new Error('Action inconnue');
  }
  fs.writeFileSync(TODOS_FILE, JSON.stringify(todos, null, 2));
}

module.exports = { readTodos, updateTodos };
