import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppShell } from "./components/Shell";
import { BASE_PATH } from "./base";
import { EventsProvider } from "./events";
import { RunsPage } from "./pages/RunsPage";
import { SchedulesPage } from "./pages/SchedulesPage";
import { SessionsPage } from "./pages/SessionsPage";
import { ThemeProvider } from "./theme";

export default function App() {
  return (
    <ThemeProvider>
      <EventsProvider>
        <BrowserRouter basename={BASE_PATH || "/"}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/" element={<Navigate to="/sessions" replace />} />
              <Route path="/sessions" element={<SessionsPage />} />
              <Route path="/schedules" element={<SchedulesPage />} />
              <Route path="/runs" element={<RunsPage />} />
              <Route path="*" element={<Navigate to="/sessions" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </EventsProvider>
    </ThemeProvider>
  );
}
