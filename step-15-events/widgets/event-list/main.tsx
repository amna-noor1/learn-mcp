import React from "react";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../shared/theme.css";
import { useWidget } from "../shared/host";

interface EventItem {
  eventId: string;
  name: string;
  timestamp: string;
  data: Record<string, unknown>;
  _meta?: { tenant: { orgId: string; userId: string; requestId: string } };
}

interface EventListData {
  events: EventItem[];
}

function EventList({ events }: { events: EventItem[] }) {
  if (events.length === 0) {
    return <div className="empty">No events found for this company.</div>;
  }

  return (
    <div className="event-list">
      {events.map((event) => (
        <div key={event.eventId} className="event-item">
          <div className="event-header">
            <span className="event-type">{event.name.replace(".", " ")}</span>
            <span className="event-time">{new Date(event.timestamp).toLocaleString()}</span>
          </div>
          <div className="event-payload">{JSON.stringify(event.data, null, 2)}</div>
          <div className="event-tenant">
            Company: {event._meta?.tenant.orgId ?? "unknown"} | User: {event._meta?.tenant.userId ?? "unknown"}
          </div>
        </div>
      ))}
    </div>
  );
}

function App() {
  const [events, setEvents] = useState<EventItem[]>([]);
  const [ready, setReady] = useState(false);
  const { isConnected, error, toolError, theme } = useWidget("EventList", (result) => {
    const data = result.data as unknown as EventListData | undefined;
    if (data?.events) {
      setEvents(data.events);
    }
    setReady(true);
  });

  const status = error || toolError ? "error" : !isConnected || !ready ? "loading" : events.length === 0 ? "empty" : "ready";
  const message = error?.message || toolError || "No events for this company.";

  return <EventList events={events} />;
}

const container = document.getElementById("root");
if (container) createRoot(container).render(<App />);