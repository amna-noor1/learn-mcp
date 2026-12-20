import { useApp, useDocumentTheme, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useRef, useState } from "react";
import { readWidgetResult, type WidgetResult } from "./data";
import type { ThemeName } from "./views";

// One connection per widget. Handlers are registered before connect().
export function useWidget(name: string, onResult: (result: ReturnType<typeof readWidgetResult>) => void) {
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;
  const [toolError, setToolError] = useState("");
  const { app, isConnected, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    autoResize: true,
    onAppCreated: (created) => {
      created.ontoolresult = (result) => {
        const parsed = readWidgetResult(result as WidgetResult);
        if (parsed.isError) setToolError(parsed.text || "The tool returned an error.");
        else setToolError("");
        onResultRef.current(parsed);
      };
      created.onerror = (cause) => {
        setToolError(cause instanceof Error ? cause.message : "The widget hit an error.");
      };
    },
  });
  useHostStyles(app, app?.getHostContext());
  const theme = useDocumentTheme();
  const shown: ThemeName = theme === "dark" ? "dark" : "light";
  return { app, isConnected, error, toolError, theme: shown };
}
