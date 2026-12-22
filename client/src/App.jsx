import { useState, useEffect, lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route, Link } from 'react-router-dom';
import { Sun, Moon } from 'lucide-react';
import { ClerkProvider } from '@clerk/clerk-react';

const LoginContainer = lazy(() => import('./components/Login/LoginContainer'));
const ProjectUploadContainer = lazy(() => import('./components/ProjectUpload/ProjectUploadContainer'));
const WorkspaceContainer = lazy(() => import('./components/Workspace/WorkspaceContainer'));
const LecturerDashboardContainer = lazy(() => import('./components/LecturerDashboard/LecturerDashboardContainer'));

// Clerk publishable key (public by design — safe to ship in the bundle).
const PUBLISHABLE_KEY = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;

/**
 * App shell: wraps everything in Clerk auth + the router, renders the persistent
 * header (title + theme toggle), and defines the routes:
 *   /                      start a review (GitHub link or local folder)
 *   /upload                same form (old link)
 *   /workspace/:projectId  the review workspace
 *   /login, /dashboard     login + lecturer dashboard: hidden in the code review bot
 *                          prototype (not linked anywhere), kept reachable by URL
 *
 * Routes aren't guarded on the client — the dashboard's data API enforces the
 * lecturer allowlist server-side, so a non-lecturer simply sees no data.
 */
function App() {
  // Theme is persisted in localStorage; default is dark unless 'light' was saved.
  const [isLightMode, setIsLightMode] = useState(() => {
    return localStorage.getItem('theme') === 'light';
  });

  // Reflect the theme onto <html> (Tailwind's `.light` overrides) and persist it.
  useEffect(() => {
    if (isLightMode) {
      document.documentElement.classList.add('light');
      localStorage.setItem('theme', 'light');
    } else {
      document.documentElement.classList.remove('light');
      localStorage.setItem('theme', 'dark');
    }
  }, [isLightMode]);

  const toggleTheme = () => setIsLightMode(!isLightMode);

  return (
    <ClerkProvider publishableKey={PUBLISHABLE_KEY}>
      <Router>
        <div className="h-screen w-screen overflow-hidden bg-background text-foreground flex flex-col transition-colors duration-300 print:h-auto print:overflow-visible">
          <header className="border-b border-border p-4 flex justify-between items-center bg-card shrink-0 print:hidden transition-colors duration-300">
            <h1 className="text-xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-blue-400 to-emerald-400">
              <Link to="/">Reviewly - Code Review Bot</Link>
            </h1>
            <button 
              onClick={toggleTheme} 
              className="p-2 rounded-full hover:bg-muted text-foreground transition-colors"
              aria-label="Toggle theme"
            >
              {isLightMode ? <Moon className="w-5 h-5" /> : <Sun className="w-5 h-5" />}
            </button>
          </header>
          <main className="flex-1 flex overflow-hidden print:overflow-visible">
            <Suspense fallback={<div className="flex-1 bg-background" />}>
              <Routes>
                <Route path="/" element={<ProjectUploadContainer />} />
                <Route path="/login" element={<LoginContainer />} />
                <Route path="/upload" element={<ProjectUploadContainer />} />
                <Route path="/workspace/:projectId" element={<WorkspaceContainer />} />
                <Route path="/dashboard" element={<LecturerDashboardContainer />} />
              </Routes>
            </Suspense>
          </main>
        </div>
      </Router>
    </ClerkProvider>
  );
}

export default App;
