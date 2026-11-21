import "@fontsource-variable/fraunces";
import "@fontsource-variable/fraunces/wght-italic.css";
import "@fontsource-variable/geist";
import "@fontsource-variable/jetbrains-mono";
import "katex/dist/katex.min.css";
import "./styles/app.css";

import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Link, RouterProvider } from "react-router";
import { Layout } from "./components/Layout";
import { ToastProvider } from "./components/ui";
import { queryClient } from "./lib/api";
import { applyTheme, getThemePref, watchSystemTheme } from "./lib/theme";
import { CoursePage } from "./pages/CoursePage";
import { Dashboard } from "./pages/Dashboard";
import { ExamsPage } from "./pages/ExamsPage";
import { HistoryPage } from "./pages/HistoryPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TopicPage } from "./pages/TopicPage";

applyTheme(getThemePref());
watchSystemTheme();

function NotFound() {
  return (
    <div className="page narrow">
      <div className="empty">
        <strong>That page doesn't exist.</strong>
        <Link to="/" className="btn small">
          Back to Today
        </Link>
      </div>
    </div>
  );
}

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: "/", element: <Dashboard /> },
      { path: "/courses/:id", element: <CoursePage /> },
      { path: "/topics/:id", element: <TopicPage /> },
      { path: "/exams", element: <ExamsPage /> },
      { path: "/history", element: <HistoryPage /> },
      { path: "/settings", element: <SettingsPage /> },
      { path: "*", element: <NotFound /> },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
