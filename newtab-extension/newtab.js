// Shows the local dashboard in the new tab page, once the server answers
// (right after Windows logon it may still be starting).
const DASHBOARD_URL = 'http://localhost:3100';
const RETRY_MS = 500;

async function serverIsUp() {
  try {
    // An opaque "no-cors" response is enough to know the server is listening
    await fetch(DASHBOARD_URL + '/health', { mode: 'no-cors', cache: 'no-store' });
    return true;
  } catch {
    return false;
  }
}

async function showDashboard() {
  if (!(await serverIsUp())) {
    setTimeout(showDashboard, RETRY_MS);
    return;
  }
  const frame = document.createElement('iframe');
  frame.src = DASHBOARD_URL;
  frame.title = 'MyDashboard';
  frame.allow = 'clipboard-write'; // lets the dashboard copy ticket references

  document.body.append(frame);
  document.getElementById('waiting').hidden = true;
}

showDashboard();
