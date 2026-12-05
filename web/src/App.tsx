import { useCallback, useEffect, useState } from "react";
import { Dashboard } from "./pages/Dashboard";
import { EditorPage } from "./pages/EditorPage";
import { ViewPage } from "./pages/ViewPage";

export function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname);

  const navigate = useCallback((nextPath: string) => {
    if (nextPath !== window.location.pathname) {
      window.history.pushState({}, "", nextPath);
      setPathname(nextPath);
    }
  }, []);

  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const editMatch = pathname.match(/^\/d\/([^/]+)\/?$/);
  if (editMatch) {
    return <EditorPage editToken={decodeURIComponent(editMatch[1])} onNavigate={navigate} />;
  }

  const viewMatch = pathname.match(/^\/v\/([^/]+)\/?$/);
  if (viewMatch) {
    return <ViewPage viewToken={decodeURIComponent(viewMatch[1])} onNavigate={navigate} />;
  }

  return <Dashboard onNavigate={navigate} />;
}
