import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../shared/theme.css";
import { cell } from "../shared/data";
import { useWidget } from "../shared/host";
import { TaskStatusView, type TaskSummary } from "../shared/views";

function asSummary(value: unknown): TaskSummary | null {
  if (!value || typeof value !== "object") return null;
  return value as TaskSummary;
}

function TaskStatus() {
  const [taskId, setTaskId] = useState("");
  const [taskStatus, setTaskStatus] = useState("working");
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState("");
  const [summary, setSummary] = useState<TaskSummary | null>(null);
  const [ready, setReady] = useState(false);
  const { isConnected, error, toolError, theme } = useWidget("TaskStatus", (result) => {
    const data = result.data;
    setTaskId(cell(data.task_id ?? data.taskId ?? data.run_id));
    setTaskStatus(cell(data.task_status ?? data.status) || "working");
    const parsed = Number(data.progress);
    setProgress(Number.isFinite(parsed) ? parsed : 0);
    setMessage(cell(data.status_message ?? data.statusMessage) || result.text);
    setSummary(asSummary(data.summary));
    setReady(true);
  });
  const status = error || toolError ? "error" : !isConnected || !ready ? "loading" : "ready";
  return (
    <TaskStatusView
      taskId={taskId}
      taskStatus={taskStatus}
      progress={progress}
      message={error?.message || toolError || message}
      summary={summary}
      status={status}
      theme={theme}
    />
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<TaskStatus />);
