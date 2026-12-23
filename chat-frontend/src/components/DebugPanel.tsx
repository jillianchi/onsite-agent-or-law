'use client';

import { useState } from 'react';
import { X } from 'lucide-react';
import { OPENROUTER_CHAT_ENDPOINT } from '@/src/lib/openrouter';
import { cn } from '@/src/lib/utils';
import type { ConversationTurn, RunResult, TraceEvent } from '@/src/lib/types';

export interface DebugEntry {
  timestamp: string;
  request: { message: string; historyLength: number; model?: string };
  response: unknown;
  metrics?: RunResult['metrics'];
  trace?: TraceEvent[];
}

export function DebugPanel({ isOpen, onClose, conversationHistory, debugLog, settings, checkoutRequests, checkoutRequestCount = 0 }: {
  isOpen: boolean; onClose: () => void; conversationHistory: ConversationTurn[];
  debugLog: DebugEntry[]; settings?: React.ReactNode; checkoutRequests?: React.ReactNode; checkoutRequestCount?: number;
}) {
  const [tab, setTab] = useState<'settings' | 'log' | 'history'>('settings');
  return <div className="demo-console-dock" data-open={isOpen} aria-hidden={!isOpen} inert={!isOpen}>
    <aside aria-labelledby="demo-console-title"
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } }}
      className="demo-console-content bg-card border-t md:border-t-0 md:border-l border-border flex flex-col min-h-0 min-w-0">
      <div className="flex items-center justify-between px-4 py-3 border-b border-border">
        <h2 id="demo-console-title" className="text-sm font-semibold">Demo console</h2>
        <button onClick={onClose} aria-label="Close demo console" className="p-1 text-muted-foreground hover:text-foreground"><X className="size-4" /></button>
      </div>
      <nav aria-label="Demo console sections" className="flex gap-1 p-2 border-b border-border flex-wrap shrink-0">
        {(['settings', 'log', 'history'] as const).map(value => <button key={value} onClick={() => setTab(value)} aria-pressed={tab === value}
          className={cn('px-3 py-2 text-xs rounded-md', tab === value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent')}>
          {value === 'settings' ? 'Settings' : value === 'log' ? `Requests (${debugLog.length + checkoutRequestCount})` : `History (${conversationHistory.length})`}
        </button>)}
      </nav>
      <div className="flex-1 overflow-y-auto min-h-0">
        {tab === 'settings' && settings}
        {tab === 'log' && <div className="p-4 space-y-4">
          {checkoutRequests}
          <h3 className="text-sm font-semibold border-t border-border pt-4">Model & catalog</h3>
          {!debugLog.length && <p className="text-sm text-muted-foreground">No model requests yet.</p>}
          {[...debugLog].reverse().map((entry, i) => <details open={i === 0} key={debugLog.length - 1 - i} className="border border-border rounded-lg p-3">
            <summary className="cursor-pointer text-sm"><span className="text-xs text-muted-foreground">{entry.timestamp}</span><span className="block mt-1 break-all">{entry.request.model}</span><span className="block text-xs mt-1">{entry.request.message}</span></summary>
            {entry.metrics && <div className="text-xs text-muted-foreground mt-3 space-y-1">
              <p>{(entry.metrics.elapsedMs / 1000).toFixed(1)}s model + tool flow · {entry.metrics.calls} model calls</p>
              <p>Provider: {entry.metrics.providers.join(', ') || 'not reported'}</p>
              <p>{entry.metrics.inputTokens} input / {entry.metrics.outputTokens} output tokens</p>
              <p>Reported cost: {entry.metrics.cost === null ? 'unavailable' : `$${entry.metrics.cost.toFixed(6)}`}</p>
            </div>}
            <div className="space-y-3 mt-3">{entry.trace?.map((event, index, trace) => {
              if (event.type === 'model_response') return null;
              if (event.type === 'tool_result') return <details key={index} className="border border-border rounded p-2">
                <summary className="text-xs cursor-pointer">Local app action: {event.label}</summary><Pre value={event.data} />
              </details>;
              const response = trace[index + 1]?.type === 'model_response' ? trace[index + 1] : undefined;
              const payload = event.data as { model?: string; provider?: unknown };
              return <section key={index} aria-label={event.label} className="border border-border rounded-lg p-3 space-y-2 min-w-0">
                <h4 className="text-xs font-semibold">{event.label}</h4>
                <p className="text-xs font-mono break-all">{event.http?.method ?? 'POST'} {event.http?.url ?? OPENROUTER_CHAT_ENDPOINT}</p>
                <p className="text-xs text-muted-foreground">Actual model and provider parameters</p>
                <Pre value={{ model: payload.model, provider: payload.provider }} />
                <details><summary className="text-xs cursor-pointer">Full API request body (messages, tools, parameters)</summary><Pre value={event.data} /></details>
                <details open><summary className="text-xs cursor-pointer">API response{response?.http?.status ? ` · HTTP ${response.http.status}` : ''}{response?.elapsedMs !== undefined ? ` · ${(response.elapsedMs / 1000).toFixed(1)}s` : ''}</summary>
                  {response ? <Pre value={response.data} /> : <p className="text-xs text-muted-foreground mt-2">No response received. See the application error below.</p>}
                </details>
              </section>;
            })}</div>
            <details className="mt-3"><summary className="text-xs cursor-pointer">Application request and response</summary><Pre value={{ request: entry.request, response: entry.response }} /></details>
            <button onClick={() => download(entry)} className="text-xs underline mt-3">Download trace</button>
          </details>)}
        </div>}
        {tab === 'history' && <div className="p-4 space-y-3">
          {!conversationHistory.length && <p className="text-sm text-muted-foreground">No conversation history yet.</p>}
          {conversationHistory.map((turn, i) => <div key={i}><span className="text-xs uppercase font-semibold">{turn.role}</span><Pre value={turn.content} /></div>)}
        </div>}
      </div>
    </aside>
  </div>;
}

function Pre({ value }: { value: unknown }) {
  return <pre className="text-[11px] font-mono bg-background border border-border rounded p-2 mt-2 overflow-auto max-h-96 whitespace-pre-wrap break-all">{JSON.stringify(value, null, 2)}</pre>;
}
function download(entry: DebugEntry) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(entry, null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'openrouter-shopping-trace.json'; anchor.click(); URL.revokeObjectURL(url);
}
