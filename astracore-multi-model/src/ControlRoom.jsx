import { useState, useEffect, useRef, useCallback } from "react";

const RISK_COLORS = { low: "text-emerald-400", medium: "text-amber-400", high: "text-rose-400" };

export default function ControlRoom() {
  const [models, setModels] = useState([]);
  const [model, setModel] = useState("");
  const [messages, setMessages] = useState([{ role: "user", content: "" }]);
  const [risk, setRisk] = useState("medium");
  const [approvalId, setApprovalId] = useState(null);
  const [streamText, setStreamText] = useState("");
  const [status, setStatus] = useState("IDLE");
  const [error, setError] = useState(null);
  const [costEstimate, setCostEstimate] = useState(null);
  const [runs, setRuns] = useState([]);
  const [darkMode, setDarkMode] = useState(true);
  const [confirmKill, setConfirmKill] = useState(false);
  const [loading, setLoading] = useState(false);
  const [jsonValid, setJsonValid] = useState(true);
  const [auditResult, setAuditResult] = useState(null);
  const eventSource = useRef(null);

  const selectedModel = models.find(m => m.id === model);

  useEffect(() => {
    fetch("/api/control/models")
      .then(r => r.json())
      .then(d => setModels(d.models?.data || []))
      .catch(e => setError({ reason: e.message, request_id: null }));
  }, []);

  useEffect(() => {
    const content = messages[0]?.content || "";
    if (!content.trim()) { setJsonValid(true); return; }
    try { JSON.parse(content); setJsonValid(true); }
    catch { setJsonValid(false); }
  }, [messages]);

  const fetchCost = useCallback(async () => {
    if (!model || !messages[0]?.content) return;
    try {
      const res = await fetch("/api/control/cost/estimate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, messages, risk_tier: risk })
      });
      const data = await res.json();
      setCostEstimate(data.estimate);
    } catch {
      setCostEstimate({ estimated_usd: null, note: "ESTIMATE_FAILED" });
    }
  }, [model, messages, risk]);

  useEffect(() => { fetchCost(); }, [fetchCost]);

  const requestApproval = async () => {
    if (!model || !messages[0]?.content || !jsonValid) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/controlled-run/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, messages, risk_tier: risk })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.reason || "APPROVAL_FAILED");
      setApprovalId(data.approval_id);
      setStatus("PENDING_APPROVAL");
      setRuns(prev => [...prev, { id: data.approval_id, model, risk, status: "PENDING_APPROVAL" }]);
    } catch (e) {
      setError({ reason: e.message, request_id: null });
      setStatus("ERROR");
    } finally {
      setLoading(false);
    }
  };

  const startStream = () => {
    if (!approvalId) return;
    setStreamText("");
    setStatus("STREAMING");
    eventSource.current = new EventSource(`/api/controlled-run/runs/${approvalId}/stream`);
    eventSource.current.onmessage = (e) => setStreamText(prev => prev + e.data);
    eventSource.current.onerror = () => {
      setStatus("STREAM_ERROR");
      eventSource.current?.close();
    };
  };

  const kill = async () => {
    if (!approvalId) return;
    if (!confirmKill) { setConfirmKill(true); return; }
    setLoading(true);
    try {
      await fetch(`/api/controlled-run/runs/${approvalId}/kill`, { method: "POST" });
      eventSource.current?.close();
      setStatus("KILLED");
      setRuns(prev => prev.map(r => r.id === approvalId ? { ...r, status: "KILLED" } : r));
      setConfirmKill(false);
    } catch (e) {
      setError({ reason: e.message, request_id: null });
    } finally {
      setLoading(false);
    }
  };

  const verifyAudit = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/control/audit/verify");
      const data = await res.json();
      setAuditResult(data);
    } catch (e) {
      setAuditResult({ valid: false, reason: e.message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const handler = (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) requestApproval();
      if (e.key === "Escape") { setConfirmKill(false); eventSource.current?.close(); setStatus("IDLE"); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [model, messages, risk, approvalId]);

  useEffect(() => {
    return () => eventSource.current?.close();
  }, []);

  const bg = darkMode ? "bg-zinc-950 text-zinc-100" : "bg-zinc-50 text-zinc-900";
  const panel = darkMode ? "bg-zinc-900 border-zinc-800" : "bg-white border-zinc-200";
  const input = darkMode ? "bg-zinc-800 border-zinc-700 text-zinc-100" : "bg-zinc-100 border-zinc-300 text-zinc-900";

  return (
    <div className={`min-h-screen ${bg} p-4 md:p-8 font-mono text-sm transition-colors duration-200 max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-3 gap-6 md:gap-8 items-start antialiased subpixel-antialiased` }>
      <div className="lg:col-span-2 space-y-6">
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">AstraCore Control Room</h1>
            <p className="text-zinc-500 text-xs mt-1">Multi-model governance · fail-closed · tamper-evident</p>
          </div>
          <button
            onClick={() => setDarkMode(!darkMode)}
            className="px-3 py-1.5 rounded border text-xs ${panel} hover:opacity-80 transition-opacity"
          >
            {darkMode ? "Light" : "Dark"} mode
          </button>
        </header>

        {error && (
          <div className="p-4 rounded border border-rose-500/50 bg-rose-500/10 text-rose-300 text-xs">
            <strong>ERROR:</strong> {error.reason}
            {error.request_id && <span className="block mt-1 opacity-70">request_id: {error.request_id}</span>}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <label className="text-xs text-zinc-500 uppercase tracking-wider">Model</label>
            <select
              value={model}
              onChange={e => setModel(e.target.value)}
              className={`w-full p-2.5 rounded border ${input} focus:ring-2 focus:ring-amber-500/50 outline-none transition-all`}
            >
              <option value="">Select model</option>
              {models.map(m => (
                <option key={m.id} value={m.id}>{(m.id || "").slice(0, 60)}</option>
              ))}
            </select>
            {selectedModel && (
              <div className="flex gap-4 text-xs text-zinc-500 pt-1">
                <span>ID: {selectedModel.id}</span>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <label className="text-xs text-zinc-500 uppercase tracking-wider">Risk Tier</label>
            <select
              value={risk}
              onChange={e => setRisk(e.target.value)}
              className={`w-full p-2.5 rounded border ${input} focus:ring-2 focus:ring-amber-500/50 outline-none transition-all`}
            >
              <option value="low">Low — auto-approve</option>
              <option value="medium">Medium — approval required</option>
              <option value="high">High — forced approval</option>
            </select>
            <span className={`text-xs font-bold ${RISK_COLORS[risk]} uppercase` }>{risk}</span>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex justify-between items-center">
            <label className="text-xs text-zinc-500 uppercase tracking-wider">Messages (JSON)</label>
            <span className={jsonValid ? "text-emerald-500" : "text-rose-500" }>
              {jsonValid ? "Valid JSON" : "Invalid JSON"}
            </span>
          </div>
          <textarea
            value={messages[0]?.content || ""}
            onChange={e => setMessages([{ role: "user", content: e.target.value }])}
            rows={6}
            spellCheck={false}
            className={`w-full p-3 rounded border font-mono text-xs ${input} ${!jsonValid ? "border-rose-500" : ""} focus:ring-2 focus:ring-amber-500/50 outline-none transition-all`}
            placeholder='[{"role": "user", "content": "..."}]'
          />
        </div>

        {costEstimate && (
          <div className="p-3 rounded border ${panel} text-xs flex justify-between">
            <span className="text-zinc-500">Estimated cost</span>
            <span className="font-mono">
              {costEstimate.estimated_usd != null ? `$${(costEstimate.estimated_usd).toFixed(4)}` : costEstimate.note}
            </span>
          </div>
        )}

        <div className="flex flex-wrap gap-3">
          <button
            onClick={requestApproval}
            disabled={loading || !model || !jsonValid || !messages[0]?.content}
            className="px-5 py-2.5 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-medium transition-all flex items-center gap-2"
          >
            {loading && <span className="animate-spin w-4 h-4 border-2 border-white/30 border-t-white rounded-full"></span>}
            Request Approval
          </button>
          <button
            onClick={startStream}
            disabled={loading || !approvalId || status === "STREAMING"}
            className="px-5 py-2.5 rounded border border-emerald-600 text-emerald-400 hover:bg-emerald-600/10 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
          >
            Start Stream
          </button>
          <button
            onClick={kill}
            disabled={loading || !approvalId}
            className="px-5 py-2.5 rounded border border-rose-600 text-rose-400 hover:bg-rose-600/10 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
          >
            {confirmKill ? "Confirm Kill?" : "Kill Run"}
          </button>
          <button
            onClick={verifyAudit}
            disabled={loading}
            className="px-5 py-2.5 rounded border border-zinc-600 text-zinc-400 hover:bg-zinc-600/10 disabled:opacity-40 transition-all"
          >
            Verify Audit Chain
          </button>
        </div>

        <div className="flex justify-between items-center text-xs">
          <span className="text-zinc-500">
            Status: <span className="font-bold text-zinc-300">{status}</span>
            {approvalId && <span className="ml-3 opacity-60">Approval: {approvalId.slice(0, 8)}...</span>}
          </span>
          <span className="text-zinc-600">Ctrl+Enter to submit · Esc to cancel</span>
        </div>

        <pre className="bg-black text-emerald-400 p-4 rounded border border-zinc-800 min-h-[200px] overflow-auto text-xs leading-relaxed whitespace-pre-wrap">
          {streamText || "// stream output will appear here"}
        </pre>
      </div>

      <div className="space-y-6">
        <div className="p-4 rounded border ${panel}">
          <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-500 mb-3">Active Runs</h3>
          {runs.length === 0 ? (
            <p className="text-zinc-600 text-xs">No active runs</p>
          ) : (
            <ul className="space-y-2">
              {runs.map(r => (
                <li key={r.id} className="flex justify-between items-center text-xs p-2 rounded bg-zinc-800/50">
                  <span className="truncate max-w-[120px]">{r.id.slice(0, 8)}</span>
                  <span className={r.status === "KILLED" ? "text-rose-400" : r.status === "STREAMING" ? "text-emerald-400" : "text-amber-400"}>
                    {r.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {auditResult && (
          <div className="p-4 rounded border ${auditResult.status === "OK" ? "border-emerald-500/50 bg-emerald-500/10" : "border-rose-500/50 bg-rose-500/10"}">
            <h3 className="text-xs font-bold uppercase tracking-wider mb-2">Audit Verification</h3>
            <p className="text-xs">{auditResult.status} — {auditResult.checked || 0} entries checked</p>
            {auditResult.reason && <p className="text-rose-300 text-xs mt-1">{auditResult.reason}</p>}
          </div>
        )}

        <div className="p-4 rounded border ${panel} text-xs text-zinc-500 space-y-2">
          <h3 className="font-bold uppercase tracking-wider text-zinc-400">Policy Canon</h3>
          <p>low_risk_auto: <span className="text-emerald-400">true</span></p>
          <p>high_risk_tools_force_approval: <span className="text-rose-400">true</span></p>
          <p>max_tools_auto: <span className="text-zinc-300">0</span></p>
        </div>
      </div>
    </div>
  );
}
