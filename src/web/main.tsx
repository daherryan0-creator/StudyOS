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
import { RevisionListPage, RevisionNewPage, RevisionPlanPage } from "./pages/RevisionPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TopicPage } from "./pages/TopicPage";
import { DocumentPage } from "./pages/DocumentPage";
import { LibraryPage } from "./pages/LibraryPage";
import { MistakesPage } from "./pages/MistakesPage";
import { NotePage, NotesListPage } from "./pages/NotesPage";
import { CardsPage } from "./pages/CardsPage";
import { SolvePage } from "./pages/SolvePage";
import { TutorPage } from "./pages/TutorPage";

applyTheme(getThemePref());
// Load KaTeX's main fonts up front: otherwise maths can render invisibly for a moment
// the first time it appears (e.g. on a flashcard's answer side).
try {
  void document.fonts.load("1em KaTeX_Main");
  void document.fonts.load("italic 1em KaTeX_Math");
} catch {
  /* fonts API unavailable: maths still renders once the fonts arrive */
}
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
      { path: "/tutor", element: <TutorPage /> },
      { path: "/tutor/:id", element: <TutorPage /> },
      { path: "/library", element: <LibraryPage /> },
      { path: "/library/:id", element: <DocumentPage /> },
      { path: "/mistakes", element: <MistakesPage /> },
      { path: "/revise", element: <RevisionListPage /> },
      { path: "/revise/new", element: <RevisionNewPage /> },
      { path: "/revise/:id", element: <RevisionPlanPage /> },
      { path: "/notes", element: <NotesListPage /> },
      { path: "/notes/:id", element: <NotePage /> },
      { path: "/cards", element: <CardsPage /> },
      { path: "/solve", element: <SolvePage /> },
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
