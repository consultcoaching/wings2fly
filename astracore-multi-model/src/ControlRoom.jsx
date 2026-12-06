import { useState, useEffect, useRef } from "react";

export default function ControlRoom() {
  const [models, setModels] = useState([]);
  const [model, setModel] = useState("");
  const [messages, setMessages] = useState([{ role: "user", content: "" }]);
  const [risk, setRisk] = useState("medium");
  const [approvalId, setApprovalId] = useState(null);
  const [streamText, setStreamText] = useState("");
  const [status, setStatus] = useState("");
  const eventSource = useRef(null);

  useEffect(() => {
    fetch("/api/control/models").then(r => r.json()).then(d => setModels(d.models?.data || []));
  }, []);

  const requestApproval = async () => {
    const res = await fetch("/api/controlled-run/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages, risk_tier: risk })
    });
    const data = await res.json();
    setApprovalId(data.approval_id);
    setStatus("PENDING_APPROVAL");
  };

  const startStream = () => {
    if (!approvalId) return;
    setStreamText("");
    eventSource.current = new EventSource(`/api/controlled-run/runs/${approvalId}/stream`);
    eventSource.current.onmessage = (e) => setStreamText(prev => prev + e.data);
    eventSource.current.onerror = () => setStatus("STREAM_ERROR");
  };

  const kill = async () => {
    if (!approvalId) return;
    await fetch(`/api/controlled-run/runs/${approvalId}/kill`, { method: "POST" });
    eventSource.current?.close();
    setStatus("KILLED");
  };

  return (
    <div style={{ padding: 20, fontFamily: "system-ui" }}>
      <h2>AstraCore Control Room</h2>
      <select value={model} onChange={e => setModel(e.target.value)}>
        <option value="">Kies model</option>
        {models.map(m => <option key={m.id} value={m.id}>{m.id}</option>)}
      </select>
      <select value={risk} onChange={e => setRisk(e.target.value)}>
        <option value="low">Low</option>
        <option value="medium">Medium</option>
        <option value="high">High</option>
      </select>
      <textarea value={messages[0].content} onChange={e => setMessages([{ role: "user", content: e.target.value }])} rows={4} style={{ width: "100%", marginTop: 10 }} />
      <div style={{ marginTop: 10 }}>
        <button onClick={requestApproval}>Vraag approval</button>
        <button onClick={startStream} disabled=!{approvalId}>Start stream</button>
        <button onClick={kill} disabled=!{approvalId}>Kill</button>
      </div>
      <p>Status: {status} | Approval: {approvalId}</p>
      <pre style={{ background: "#111", color: "#0f0", padding: 10, minHeight: 120 }}>{streamText}</pre>
    </div>
  );
}
