import { useState } from 'react';
import { createBrowserRouter, RouterProvider, type RouteObject } from 'react-router';
import { AppShell } from './components/AppShell.tsx';
import { ConnectionProvider } from './hooks/connection.tsx';
import { SharedDataProvider } from './hooks/data.tsx';
import { AgentActivity } from './pages/AgentActivity.tsx';
import { MissionControl } from './pages/MissionControl.tsx';
import { MorningBrief } from './pages/MorningBrief.tsx';
import { NotFound } from './pages/NotFound.tsx';
import { PullRequests } from './pages/PullRequests.tsx';
import { RepairReview } from './pages/RepairReview.tsx';
import { Repositories } from './pages/Repositories.tsx';
import { Settings } from './pages/Settings.tsx';
import { TimeMachine } from './pages/TimeMachine.tsx';

export const routes: RouteObject[] = [
  {
    element: (
      <ConnectionProvider>
        <SharedDataProvider>
          <AppShell />
        </SharedDataProvider>
      </ConnectionProvider>
    ),
    children: [
      { index: true, element: <MissionControl /> },
      { path: 'repositories', element: <Repositories /> },
      { path: 'pull-requests', element: <PullRequests /> },
      { path: 'repairs', element: <RepairReview /> },
      { path: 'repairs/:jobId', element: <RepairReview /> },
      { path: 'activity', element: <AgentActivity /> },
      { path: 'time-machine', element: <TimeMachine /> },
      { path: 'brief', element: <MorningBrief /> },
      { path: 'settings', element: <Settings /> },
      { path: '*', element: <NotFound /> },
    ],
  },
];

export function App() {
  const [router] = useState(() => createBrowserRouter(routes));
  return <RouterProvider router={router} />;
}
